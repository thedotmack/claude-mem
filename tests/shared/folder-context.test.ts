import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  folderContextOf,
  folderContextUpdates,
  folderFilesOn,
  saveFolderContext,
  teamBriefOn,
} from '../../src/shared/folder-context.js';

const NOTHING_CHOSEN = {
  CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED: 'false',
  CLAUDE_MEM_FOLDER_MD_PROJECTS: '[]',
  CLAUDE_MEM_TEAMBRAIN_BRIEF_EXCLUDE: '[]',
};

describe('folder context settings', () => {
  it('adds the team brief everywhere and folder files nowhere until someone chooses', () => {
    expect(teamBriefOn(NOTHING_CHOSEN, 'web')).toBe(true);
    expect(folderFilesOn(NOTHING_CHOSEN, 'web')).toBe(false);
    expect(folderContextOf(NOTHING_CHOSEN)).toEqual({ folderFilesEverywhere: false, folderFiles: [], briefLeftOut: [] });
  });

  it('matches a folder by its TeamBrain key, so a worktree answers as its repository', () => {
    const settings = { ...NOTHING_CHOSEN, CLAUDE_MEM_FOLDER_MD_PROJECTS: '["web"]', CLAUDE_MEM_TEAMBRAIN_BRIEF_EXCLUDE: '["api"]' };
    expect(folderFilesOn(settings, 'Web/feature-branch')).toBe(true);
    expect(folderFilesOn(settings, 'api')).toBe(false);
    expect(teamBriefOn(settings, 'API')).toBe(false);
    expect(teamBriefOn(settings, 'web')).toBe(true);
  });

  it('keeps distinct org/repo slugs isolated while folding single-segment worktrees', () => {
    const settings = {
      ...NOTHING_CHOSEN,
      CLAUDE_MEM_FOLDER_MD_PROJECTS: '["web","acme/web"]',
      CLAUDE_MEM_TEAMBRAIN_BRIEF_EXCLUDE: '["acme/api"]',
    };
    expect(folderFilesOn(settings, 'Web/feature-branch')).toBe(true);
    expect(folderFilesOn(settings, 'acme/web')).toBe(true);
    expect(folderFilesOn(settings, 'acme/web/wt-1')).toBe(true);
    expect(folderFilesOn(settings, 'acme/api')).toBe(false);
    expect(teamBriefOn(settings, 'acme/api')).toBe(false);
    expect(teamBriefOn(settings, 'acme/api/wt-1')).toBe(false);
    expect(teamBriefOn(settings, 'acme/web')).toBe(true);

    const updates = folderContextUpdates(settings, {
      'acme/api': { files: true, brief: true },
      'Web/feature-branch': { files: false, brief: true },
    });
    expect(JSON.parse(updates.CLAUDE_MEM_FOLDER_MD_PROJECTS)).toEqual(['acme/web', 'acme/api']);
    expect(JSON.parse(updates.CLAUDE_MEM_TEAMBRAIN_BRIEF_EXCLUDE)).toEqual([]);
  });

  it('keeps folder files on everywhere when the global switch is on', () => {
    const settings = { ...NOTHING_CHOSEN, CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED: 'true' };
    expect(folderFilesOn(settings, 'anything')).toBe(true);
    expect(folderContextOf(settings).folderFilesEverywhere).toBe(true);
  });

  it('reads a list saved as JSON as well as the JSON text of one, and ignores anything else', () => {
    expect(folderFilesOn({ ...NOTHING_CHOSEN, CLAUDE_MEM_FOLDER_MD_PROJECTS: ['web'] as unknown as string }, 'web')).toBe(true);
    expect(folderFilesOn({ ...NOTHING_CHOSEN, CLAUDE_MEM_FOLDER_MD_PROJECTS: 'not json' }, 'web')).toBe(false);
    expect(teamBriefOn({ ...NOTHING_CHOSEN, CLAUDE_MEM_TEAMBRAIN_BRIEF_EXCLUDE: '{"web":true}' }, 'web')).toBe(true);
  });

  it('changes only the folders that were answered', () => {
    const settings = { ...NOTHING_CHOSEN, CLAUDE_MEM_FOLDER_MD_PROJECTS: '["old"]', CLAUDE_MEM_TEAMBRAIN_BRIEF_EXCLUDE: '["quiet"]' };
    const updates = folderContextUpdates(settings, {
      Web: { files: true, brief: false },
      quiet: { files: false, brief: true },
    });
    expect(JSON.parse(updates.CLAUDE_MEM_FOLDER_MD_PROJECTS)).toEqual(['old', 'web']);
    expect(JSON.parse(updates.CLAUDE_MEM_TEAMBRAIN_BRIEF_EXCLUDE)).toEqual(['web']);
  });
});

describe('saveFolderContext', () => {
  let dir: string;
  let path: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'folder-context-'));
    path = join(dir, 'settings.json');
  });

  afterEach(() => {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes the answers beside the other settings, keeping them', () => {
    writeFileSync(path, JSON.stringify({ CLAUDE_MEM_PROVIDER: 'claude', CLAUDE_MEM_FOLDER_MD_PROJECTS: '["old"]' }));
    expect(saveFolderContext({ web: { files: true, brief: false } }, path)).toEqual({ ok: true });
    const saved = JSON.parse(readFileSync(path, 'utf8'));
    expect(saved.CLAUDE_MEM_PROVIDER).toBe('claude');
    expect(JSON.parse(saved.CLAUDE_MEM_FOLDER_MD_PROJECTS)).toEqual(['old', 'web']);
    expect(JSON.parse(saved.CLAUDE_MEM_TEAMBRAIN_BRIEF_EXCLUDE)).toEqual(['web']);
  });

  it('refuses, and says why, instead of writing over a settings file it cannot read', () => {
    writeFileSync(path, '{ not json');
    const result = saveFolderContext({ web: { files: true, brief: true } }, path);
    expect(result.ok).toBe(false);
    expect(readFileSync(path, 'utf8')).toBe('{ not json');
  });
});
