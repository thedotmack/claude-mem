import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DatabaseManager } from '../../../src/services/worker/DatabaseManager.js';
import { saveMemory } from '../../../src/services/memory/save-memory.js';
import { syncRootAgentsMd } from '../../../src/services/memory/agents-md-sync.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { validateSettings } from '../../../src/services/worker/http/routes/settings-validation.js';

describe('Root AGENTS.md sync from saved memories', () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('defaults CLAUDE_MEM_AUTO_AGENTS_MD_ENABLED to false and validates boolean values', () => {
    const defaults = SettingsDefaultsManager.getAllDefaults();
    expect(defaults.CLAUDE_MEM_AUTO_AGENTS_MD_ENABLED).toBe('false');

    expect(validateSettings({ CLAUDE_MEM_AUTO_AGENTS_MD_ENABLED: 'true' }).valid).toBe(true);
    expect(validateSettings({ CLAUDE_MEM_AUTO_AGENTS_MD_ENABLED: 'false' }).valid).toBe(true);
    expect(validateSettings({ CLAUDE_MEM_AUTO_AGENTS_MD_ENABLED: 'yes' }).valid).toBe(false);
  });

  it('does not write AGENTS.md when CLAUDE_MEM_AUTO_AGENTS_MD_ENABLED is off', () => {
    const root = makeTempDir('agents-md-off-');
    const settingsPath = join(root, 'settings.json');
    const projectDir = join(root, 'project');
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(settingsPath, JSON.stringify({}), 'utf-8');

    const dbManager = new DatabaseManager(join(root, 'test.sqlite'));
    try {
      dbManager.initialize();
      const result = saveMemory(dbManager, 'demo-project', {
        title: 'Off-by-default check',
        text: 'This memory should not create AGENTS.md unless opted in.',
      }, { projectRoot: projectDir, settingsPath });

      expect(result.success).toBe(true);
      expect(existsSync(join(projectDir, 'AGENTS.md'))).toBe(false);
    } finally {
      dbManager.close();
    }
  });

  it('updates root AGENTS.md inside tagged section when enabled via saveMemory and syncRootAgentsMd', () => {
    const root = makeTempDir('agents-md-on-');
    const settingsPath = join(root, 'settings.json');
    const projectDir = join(root, 'project');
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_AUTO_AGENTS_MD_ENABLED: 'true',
      CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED: 'false',
    }), 'utf-8');

    const agentsPath = join(projectDir, 'AGENTS.md');
    writeFileSync(agentsPath, '# Custom Agent Rules\n\nKeep tests green.\n', 'utf-8');

    const dbManager = new DatabaseManager(join(root, 'test.sqlite'));
    try {
      dbManager.initialize();
      const store = dbManager.getSessionStore();
      const sessionDbId = store.createSDKSession('sess-agents', 'demo-project', 'prompt 1');
      store.setSessionCwd(sessionDbId, projectDir);

      const saved = saveMemory(dbManager, 'demo-project', {
        title: 'Use bun test for worker suites',
        text: 'Saved architectural note for future sessions.',
      }, { settingsPath });

      expect(saved.success).toBe(true);
      expect(existsSync(join(projectDir, 'CLAUDE.md'))).toBe(false);

      const content = readFileSync(agentsPath, 'utf-8');
      expect(content).toContain('# Custom Agent Rules');
      expect(content).toContain('Keep tests green.');
      expect(content).toContain('<claude-mem-context>');
      expect(content).toContain('Use bun test for worker suites');
      expect(content).toContain(`#${saved.id}`);

      // Passing AGENTS.md in filePaths skips self-trigger writes.
      const beforeSelf = readFileSync(agentsPath, 'utf-8');
      saveMemory(dbManager, 'demo-project', {
        title: 'Self-touch check',
        text: 'Should be skipped when AGENTS.md itself was touched.',
      }, { projectRoot: projectDir, settingsPath: join(root, 'disabled.json') });

      syncRootAgentsMd({
        dbManager,
        project: 'demo-project',
        projectRoot: projectDir,
        filePaths: [agentsPath],
        settingsPath,
      });
      expect(readFileSync(agentsPath, 'utf-8')).toBe(beforeSelf);
    } finally {
      dbManager.close();
    }
  });
});
