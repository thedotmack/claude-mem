import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { saveMemory } from '../../../src/services/memory/save-memory.js';
import { syncProjectMemoryMarkdownFiles } from '../../../src/services/memory/project-md-sync.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { logger } from '../../../src/utils/logger.js';

describe('syncProjectMemoryMarkdownFiles', () => {
  let tempRoot: string;
  let projectRoot: string;
  let store: SessionStore;
  let dbManager: any;
  let loggerSpies: Array<ReturnType<typeof spyOn>> = [];

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'cm-md-sync-'));
    projectRoot = join(tempRoot, 'repo');
    mkdirSync(join(projectRoot, '.git'), { recursive: true });
    mkdirSync(join(projectRoot, 'src'), { recursive: true });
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

  it('auto-updates root CLAUDE.md and AGENTS.md when memories are saved', async () => {
    writeFileSync(join(projectRoot, 'CLAUDE.md'), '# Project Docs\n\nExisting notes.\n');
    const sessionId = store.createSDKSession('sess-1', 'repo', 'initial prompt');
    store.ensureMemorySessionIdRegistered(sessionId, 'mem-1', 37777);
    store.setSessionCwd(sessionId, projectRoot, 'git_root');
    store.storeObservation('mem-1', 'repo', {
      type: 'feature',
      title: 'Added local memory sync',
      subtitle: null,
      narrative: 'Synced observations into root MD files',
      facts: [],
      concepts: [],
      files_read: [],
      files_modified: [],
    }, 1, 0, Date.now());

    await syncProjectMemoryMarkdownFiles({
      dbManager,
      project: 'repo',
      projectRoot,
      settings: {
        ...SettingsDefaultsManager.getAllDefaults(),
        CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED: 'true',
        CLAUDE_MEM_FOLDER_INCLUDE_ROOT_MD: 'true',
        CLAUDE_MEM_AUTO_AGENTS_MD_ENABLED: 'true',
        CLAUDE_MEM_FOLDER_USE_LOCAL_MD: 'false',
      },
    });

    const claudeMd = readFileSync(join(projectRoot, 'CLAUDE.md'), 'utf8');
    expect(claudeMd).toContain('Existing notes.');
    expect(claudeMd).toContain('<claude-mem-context>');
    expect(claudeMd).toContain('Added local memory sync');

    const agentsMd = readFileSync(join(projectRoot, 'AGENTS.md'), 'utf8');
    expect(agentsMd).toContain('<claude-mem-context>');
    expect(agentsMd).toContain('Added local memory sync');
  });

  it('writes CLAUDE.local.md instead of CLAUDE.md when CLAUDE_MEM_FOLDER_USE_LOCAL_MD is true', async () => {
    const sessionId = store.createSDKSession('sess-2', 'repo', 'initial prompt');
    store.ensureMemorySessionIdRegistered(sessionId, 'mem-2', 37777);
    store.storeObservation('mem-2', 'repo', {
      type: 'decision',
      title: 'Use local markdown mirror',
      subtitle: null,
      narrative: null,
      facts: [],
      concepts: [],
      files_read: [],
      files_modified: [],
    }, 1, 0, Date.now());

    await syncProjectMemoryMarkdownFiles({
      dbManager,
      project: 'repo',
      projectRoot,
      settings: {
        ...SettingsDefaultsManager.getAllDefaults(),
        CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED: 'true',
        CLAUDE_MEM_FOLDER_INCLUDE_ROOT_MD: 'true',
        CLAUDE_MEM_AUTO_AGENTS_MD_ENABLED: 'true',
        CLAUDE_MEM_FOLDER_USE_LOCAL_MD: 'true',
      },
    });

    expect(existsSync(join(projectRoot, 'CLAUDE.md'))).toBe(false);
    expect(readFileSync(join(projectRoot, 'CLAUDE.local.md'), 'utf8')).toContain('Use local markdown mirror');
    expect(readFileSync(join(projectRoot, 'AGENTS.md'), 'utf8')).toContain('Use local markdown mirror');
  });

  it('triggers markdown sync automatically when saveMemory persists a note with projectRoot', async () => {
    saveMemory(dbManager, 'repo', {
      title: 'Explicit note sync',
      text: 'Remember to keep multi-MB notes',
      project: 'repo',
      projectRoot,
    });

    // Wait a tick for the fire-and-forget sync triggered by saveMemory
    await new Promise(resolve => setTimeout(resolve, 50));

    expect(readFileSync(join(projectRoot, 'CLAUDE.md'), 'utf8')).toContain('Explicit note sync');
    expect(readFileSync(join(projectRoot, 'AGENTS.md'), 'utf8')).toContain('Explicit note sync');
  });
});
