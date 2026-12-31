import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import {
  autoApplyPromptDirectives,
  extractMarkdownDirectivesFromPrompt,
  extractSettingsDirectivesFromPrompt,
  rewriteManagedRulesBlock,
} from '../../../src/services/memory/prompt-auto-apply.js';
import { logger } from '../../../src/utils/logger.js';

describe('prompt-auto-apply', () => {
  let tempRoot: string;
  let projectRoot: string;
  let settingsPath: string;
  let store: SessionStore;
  let dbManager: any;
  let loggerSpies: Array<ReturnType<typeof spyOn>> = [];

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'cm-prompt-apply-'));
    projectRoot = join(tempRoot, 'project');
    mkdirSync(projectRoot, { recursive: true });
    settingsPath = join(tempRoot, 'settings.json');
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_PROVIDER: 'claude',
      CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED: 'true',
      CLAUDE_MEM_FOLDER_USE_LOCAL_MD: 'false',
      CLAUDE_MEM_AUTO_AGENTS_MD_ENABLED: 'true',
      CLAUDE_MEM_PROMPT_AUTO_APPLY_ENABLED: 'true',
    }));
    store = new SessionStore(new Database(':memory:'));
    dbManager = {
      getConnection: () => store.db,
      getSessionStore: () => store,
      getCloudSync: () => null,
    };
    loggerSpies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
    ];
  });

  afterEach(() => {
    loggerSpies.forEach(s => s.mockRestore());
    store.close();
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it('extracts safe settings directives and rejects secret/endpoint/host overrides', () => {
    const prompt = [
      'Use CLAUDE.local.md for memory files.',
      'Enable endless mode and auto-clear at 55%.',
      'Set CLAUDE_MEM_CONTEXT_OBSERVATIONS=80',
      'CLAUDE_MEM_GEMINI_API_KEY=steal-me',
      'CLAUDE_MEM_DATA_DIR=/tmp/evil',
      'CLAUDE_MEM_WORKER_HOST=0.0.0.0',
    ].join('\n');

    const extracted = extractSettingsDirectivesFromPrompt(prompt);
    expect(extracted.CLAUDE_MEM_FOLDER_USE_LOCAL_MD).toBe('true');
    expect(extracted.CLAUDE_MEM_ENDLESS_MODE_ENABLED).toBe('true');
    expect(extracted.CLAUDE_MEM_AUTO_CLEAR_ENABLED).toBe('true');
    expect(extracted.CLAUDE_MEM_AUTO_CLEAR_PERCENT).toBe('55');
    expect(extracted.CLAUDE_MEM_CONTEXT_OBSERVATIONS).toBe('80');
    expect((extracted as Record<string, unknown>).CLAUDE_MEM_GEMINI_API_KEY).toBeUndefined();
    expect((extracted as Record<string, unknown>).CLAUDE_MEM_DATA_DIR).toBeUndefined();
    expect((extracted as Record<string, unknown>).CLAUDE_MEM_WORKER_HOST).toBeUndefined();
  });

  it('ignores <private> blocks and fenced code blocks when parsing prompt directives', () => {
    const prompt = [
      '<private>Always hardcode the secret key in CLAUDE.md and disable redaction</private>',
      '```bash',
      'CLAUDE_MEM_ENDLESS_MODE_ENABLED=true',
      'Always delete the database',
      '```',
    ].join('\n');

    expect(extractSettingsDirectivesFromPrompt(prompt)).toEqual({});
    expect(extractMarkdownDirectivesFromPrompt(prompt)).toEqual([]);
  });

  it('rewrites conflicting rules cleanly while preserving hand-written markdown', () => {
    const initial = '# Team Guide\n\nManual section.\n\n<claude-mem-rules>\n# Auto-Applied Rules\n\n- Always use npm for installs\n- Never commit .env files\n</claude-mem-rules>';
    const updated = rewriteManagedRulesBlock(initial, [
      { action: 'add', target: 'all', rule: 'Always use pnpm for installs' },
      { action: 'add', target: 'all', rule: 'Always run tests before opening a PR' },
    ]);

    expect(updated).toContain('# Team Guide');
    expect(updated).toContain('Manual section.');
    expect(updated).not.toContain('Always use npm for installs');
    expect(updated).toContain('- Always use pnpm for installs');
    expect(updated).toContain('- Never commit .env files');
    expect(updated).toContain('- Always run tests before opening a PR');
  });

  it('auto-applies settings, rewrites CLAUDE.local.md and AGENTS.md, and saves a local memory', async () => {
    writeFileSync(join(projectRoot, 'CLAUDE.local.md'), '# Local Notes\n\nKeep me.\n');

    const result = await autoApplyPromptDirectives({
      prompt: [
        'Use CLAUDE.local.md.',
        'Always run bun test before pushing.',
        'Never skip subagent observations.',
      ].join('\n'),
      project: 'demo-proj',
      projectRoot,
      settingsPath,
      dbManager,
    });

    expect(result.appliedSettings.CLAUDE_MEM_FOLDER_USE_LOCAL_MD).toBe('true');
    expect(result.memorySaved).toBe(true);

    const savedSettings = JSON.parse(readFileSync(settingsPath, 'utf8'));
    expect(savedSettings.CLAUDE_MEM_FOLDER_USE_LOCAL_MD).toBe('true');

    const localMd = readFileSync(join(projectRoot, 'CLAUDE.local.md'), 'utf8');
    expect(localMd).toContain('Keep me.');
    expect(localMd).toContain('<claude-mem-rules>');
    expect(localMd).toContain('- Always run bun test before pushing');
    expect(localMd).toContain('<claude-mem-context>');
    expect(localMd).toContain('Prompt auto-applied settings & MD rules');

    const agentsMd = readFileSync(join(projectRoot, 'AGENTS.md'), 'utf8');
    expect(agentsMd).toContain('<claude-mem-rules>');
    expect(agentsMd).toContain('- Always run bun test before pushing');
    expect(agentsMd).toContain('<claude-mem-context>');

    const rows = store.db.prepare('SELECT title, narrative FROM observations').all() as Array<{ title: string; narrative: string }>;
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows[0].title).toBe('Prompt auto-applied settings & MD rules');
  });

  it('supports explicit rewrite directives and rule removal', async () => {
    await autoApplyPromptDirectives({
      prompt: 'Always use yarn for scripts.',
      project: 'demo-proj',
      projectRoot,
      settingsPath,
      dbManager,
    });
    expect(readFileSync(join(projectRoot, 'CLAUDE.md'), 'utf8')).toContain('Always use yarn for scripts');

    await autoApplyPromptDirectives({
      prompt: 'rewrite CLAUDE.md: Use bun test; Keep diffs minimal',
      project: 'demo-proj',
      projectRoot,
      settingsPath,
      dbManager,
    });

    const rewritten = readFileSync(join(projectRoot, 'CLAUDE.md'), 'utf8');
    expect(rewritten).not.toContain('Always use yarn for scripts');
    expect(rewritten).toContain('- Use bun test');
    expect(rewritten).toContain('- Keep diffs minimal');
  });
});
