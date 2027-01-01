import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { execFileSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DatabaseManager } from '../../../src/services/worker/DatabaseManager.js';
import { saveMemory } from '../../../src/services/memory/save-memory.js';
import { syncRootAgentsMd } from '../../../src/services/memory/agents-md-sync.js';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { validateSettings } from '../../../src/services/worker/http/routes/settings-validation.js';

describe('Root AGENTS.md sync from saved memories', () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  function gitProject(root: string, name: string): string {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
    return dir;
  }

  beforeEach(() => {
    ModeManager.getInstance().loadMode('code');
  });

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
    const projectDir = gitProject(root, 'demo-project');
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

  it('writes AGENTS.md to the checkout of the newest session even when its start is stored in seconds', async () => {
    const root = makeTempDir('agents-md-legacy-epoch-');
    const settingsPath = join(root, 'settings.json');
    const offPath = join(root, 'off.json');
    const olderDir = gitProject(makeTempDir('agents-md-older-'), 'legacy-order-project');
    const newerDir = gitProject(makeTempDir('agents-md-newer-'), 'legacy-order-project');
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_AUTO_AGENTS_MD_ENABLED: 'true',
      CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED: 'false',
    }), 'utf-8');
    writeFileSync(offPath, JSON.stringify({}), 'utf-8');

    const dbManager = new DatabaseManager(join(root, 'test.sqlite'));
    try {
      dbManager.initialize();
      const store = dbManager.getSessionStore();
      const olderId = store.createSDKSession('sess-older', 'legacy-order-project', 'older session');
      store.setSessionCwd(olderId, olderDir);
      store.db.prepare('UPDATE sdk_sessions SET started_at_epoch = ? WHERE id = ?').run(Date.UTC(2026, 0, 1), olderId);
      const newerId = store.createSDKSession('sess-newer', 'legacy-order-project', 'newer session');
      store.setSessionCwd(newerId, newerDir);
      const newerMs = Date.now() + 60_000;
      store.db.prepare('UPDATE sdk_sessions SET started_at_epoch = ? WHERE id = ?').run(Math.floor(newerMs / 1000), newerId);

      const saved = saveMemory(dbManager, 'legacy-order-project', {
        title: 'Legacy start order',
        text: 'The newest session decides where the root AGENTS.md lives.',
      }, { settingsPath: offPath });
      expect(saved.success).toBe(true);
      await syncRootAgentsMd({ dbManager, project: 'legacy-order-project', settingsPath });
      expect(existsSync(join(newerDir, 'AGENTS.md'))).toBe(true);
      expect(existsSync(join(olderDir, 'AGENTS.md'))).toBe(false);
    } finally {
      dbManager.close();
    }
  });

  it('updates root AGENTS.md inside tagged section when enabled via saveMemory and syncRootAgentsMd', async () => {
    const root = makeTempDir('agents-md-on-');
    const settingsPath = join(root, 'settings.json');
    const projectDir = gitProject(root, 'demo-project');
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
      // The save returns without waiting for the file.
      const deadline = Date.now() + 5_000;
      while (!readFileSync(agentsPath, 'utf-8').includes(`#${saved.id}`) && Date.now() < deadline) await Bun.sleep(10);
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

      await syncRootAgentsMd({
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

  it('writes only what belongs in a file people commit', async () => {
    const root = makeTempDir('agents-md-scope-');
    const enabled = { ...SettingsDefaultsManager.getAllDefaults(), CLAUDE_MEM_AUTO_AGENTS_MD_ENABLED: 'true' };
    const off = { settingsPath: join(root, 'missing.json') };
    const projectDir = gitProject(root, 'demo-project');
    const otherDir = gitProject(root, 'other-project');
    const plainDir = join(root, 'plain', 'demo-project');
    const subfolder = join(projectDir, 'packages', 'app');
    mkdirSync(plainDir, { recursive: true });
    mkdirSync(subfolder, { recursive: true });

    const dbManager = new DatabaseManager(join(root, 'test.sqlite'));
    try {
      dbManager.initialize();
      saveMemory(dbManager, 'demo-project', { title: 'Public note', text: 'Anyone may read this.' }, off);
      saveMemory(dbManager, 'demo-project', { title: 'Secret plan', text: '<private>Only for me.</private>' }, off);

      // Run from a subfolder: the file lands at the git root, without the private note.
      await syncRootAgentsMd({ dbManager, project: 'demo-project', projectRoot: subfolder, settings: enabled });
      expect(existsSync(join(subfolder, 'AGENTS.md'))).toBe(false);
      const content = readFileSync(join(projectDir, 'AGENTS.md'), 'utf-8');
      expect(content).toContain('Public note');
      expect(content).not.toContain('Secret plan');

      // A note for one project, saved from another project's checkout, or from a folder that is no checkout.
      await syncRootAgentsMd({ dbManager, project: 'demo-project', projectRoot: otherDir, settings: enabled });
      expect(existsSync(join(otherDir, 'AGENTS.md'))).toBe(false);
      await syncRootAgentsMd({ dbManager, project: 'demo-project', projectRoot: plainDir, settings: enabled });
      expect(existsSync(join(plainDir, 'AGENTS.md'))).toBe(false);
    } finally {
      dbManager.close();
    }
  });
});
