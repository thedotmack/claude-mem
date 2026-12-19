import { describe, expect, it } from 'bun:test';
import { createHash } from 'crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { contextCacheKeys, contextCacheVariantId } from '../../src/shared/context-cache.js';
import { projectModeLoads, requestProjectModeId } from '../../src/services/worker/http/routes/SearchRoutes.js';

/**
 * A session-start block rendered in a project's own mode lists that mode's
 * types, so it is cached as its own variant and never served as the global one.
 */
describe('context cache keys and project modes', () => {
  it('keys a project-mode block apart from the global block', () => {
    const global = contextCacheKeys(['claude-mem'], undefined, false, '/work/claude-mem');
    const project = contextCacheKeys(['claude-mem'], undefined, false, '/work/claude-mem', undefined, 'code--chill');
    expect(project.mode).toBe('code--chill');
    expect(global.mode).toBeUndefined();
    expect(contextCacheVariantId(project)).not.toBe(contextCacheVariantId(global));
    expect(contextCacheVariantId(project))
      .not.toBe(contextCacheVariantId(contextCacheKeys(['claude-mem'], undefined, false, undefined, undefined, 'gstack')));
  });

  it('leaves every existing global-mode variant id unchanged', () => {
    const keys = contextCacheKeys(['a', 'b'], 'claude', true, '/w');
    const legacy = createHash('sha256').update(JSON.stringify([['a', 'b'], 'claude', true, '/w'])).digest('hex');
    expect(contextCacheVariantId(keys)).toBe(legacy);
  });

  it('never confuses a colored render cwd with a mode', () => {
    const withCwd = contextCacheKeys(['a'], undefined, true, 'code--chill');
    const withMode = contextCacheKeys(['a'], undefined, true, undefined, undefined, 'code--chill');
    expect(contextCacheVariantId(withCwd)).not.toBe(contextCacheVariantId(withMode));
  });
});

describe('requestProjectModeId', () => {
  it('takes a valid mode the hook sent and drops an invalid one', () => {
    expect(requestProjectModeId(undefined, 'code--chill')).toBe('code--chill');
    expect(requestProjectModeId(undefined, 'BAD ID')).toBeUndefined();
  });

  it('reads the folder when the hook sent nothing', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'cmem-request-mode-'));
    try {
      const project = path.join(root, 'proj');
      mkdirSync(path.join(project, '.git'), { recursive: true });
      writeFileSync(path.join(project, '.claude-mem.json'), JSON.stringify({ mode: 'gstack' }));
      expect(requestProjectModeId(project, undefined)).toBe('gstack');
      expect(requestProjectModeId(undefined, undefined)).toBeUndefined();
      // An empty value is the hook's own checkout picking no mode: a folder
      // at the same path on the worker's computer must not override it.
      expect(requestProjectModeId(project, '')).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('projectModeLoads', () => {
  it('is false for a mode that falls back to the global one, so its body is never cached under that mode', () => {
    ModeManager.getInstance().loadMode('code');
    expect(projectModeLoads('code--gstack')).toBe(true);
    expect(projectModeLoads('code')).toBe(true);
    expect(projectModeLoads('no-such-mode-here')).toBe(false);
  });
});
