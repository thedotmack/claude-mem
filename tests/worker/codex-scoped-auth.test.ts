import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync, type Stats } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { provisionScopedAuth, syncScopedAuthCopy } from '../../src/services/worker/CodexAppServerClient.js';

// Codex replaces a credential file by writing a temporary file and renaming it
// over the original. It refuses to do that when the file has more than one hard
// link (`persist_failed: atomic credential replacement does not support
// hard-linked files`), which breaks both `codex login` and token refresh. A
// symlink is the supported way to share the file: Codex follows it and replaces
// the real file.

const AUTH = JSON.stringify({ auth_mode: 'chatgpt', tokens: { account_id: 'acct' } });

function fsError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: simulated`), { code });
}

describe('provisionScopedAuth', () => {
  let root: string;
  let nativeAuth: string;
  let scopedAuth: string;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-scoped-auth-')));
    const nativeHome = join(root, 'native');
    const scopedHome = join(root, 'scoped');
    mkdirSync(nativeHome);
    mkdirSync(scopedHome);
    nativeAuth = join(nativeHome, 'auth.json');
    scopedAuth = join(scopedHome, 'auth.json');
    writeFileSync(nativeAuth, AUTH);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('never leaves the user\'s credential file with a second hard link', () => {
    provisionScopedAuth(nativeAuth, scopedAuth);

    // The exact condition Codex enforces before it will save credentials.
    expect(statSync(nativeAuth).nlink).toBe(1);
    expect(readFileSync(scopedAuth, 'utf8')).toBe(AUTH);
  });

  it.each(['EPERM', 'EACCES', 'ENOTSUP'])(
    'on Windows copies the file when a symlink is not permitted (%s) instead of hard-linking it',
    code => {
      const mode = provisionScopedAuth(nativeAuth, scopedAuth, {
        platform: 'win32',
        symlink: () => { throw fsError(code); },
      });

      expect(mode).toBe('copy');
      expect(readFileSync(scopedAuth, 'utf8')).toBe(AUTH);
      expect(lstatSync(scopedAuth).isSymbolicLink()).toBe(false);
      // Two independent files: neither is a hard link of the other.
      expect(statSync(nativeAuth).nlink).toBe(1);
      expect(statSync(scopedAuth).nlink).toBe(1);
      expect(statSync(scopedAuth).ino).not.toBe(statSync(nativeAuth).ino);
    },
  );

  it('keeps the copy private to the scoped home: writes to it do not reach the user\'s file', () => {
    provisionScopedAuth(nativeAuth, scopedAuth, {
      platform: 'win32',
      symlink: () => { throw fsError('EPERM'); },
    });
    writeFileSync(scopedAuth, '{"auth_mode":"apikey"}');

    expect(readFileSync(nativeAuth, 'utf8')).toBe(AUTH);
  });

  it('uses a symlink to the real file when the platform allows one', () => {
    const calls: unknown[][] = [];
    const mode = provisionScopedAuth(nativeAuth, scopedAuth, {
      platform: 'win32',
      symlink: (...args) => { calls.push(args); },
      copy: () => { throw new Error('must not copy when a symlink worked'); },
    });

    expect(mode).toBe('symlink');
    expect(calls).toEqual([[nativeAuth, scopedAuth, 'file']]);
  });

  it('does not hide other symlink failures behind a copy on Windows', () => {
    expect(() => provisionScopedAuth(nativeAuth, scopedAuth, {
      platform: 'win32',
      symlink: () => { throw fsError('EEXIST'); },
      copy: () => { throw new Error('must not copy on an unrelated error'); },
    })).toThrow('EEXIST');
  });

  it('never replaces the symlink with a copy on other platforms', () => {
    // A copy would silently diverge from the user's login on macOS and Linux,
    // where symlinks are always available. Fail loudly instead.
    expect(() => provisionScopedAuth(nativeAuth, scopedAuth, {
      platform: 'linux',
      symlink: () => { throw fsError('EPERM'); },
      copy: () => { throw new Error('must not copy off Windows'); },
    })).toThrow('EPERM');
  });
});

// #7044: a copy-mode private auth.json is a snapshot, and Codex refresh tokens
// are single use. Whichever side refreshed last must win, or the loser's next
// refresh fails with "refresh token already used" — the observer when the
// user's session refreshed, and the user's own sessions when the observer did.
describe('syncScopedAuthCopy', () => {
  let root: string;
  let nativeAuth: string;
  let scopedAuth: string;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-scoped-auth-sync-')));
    nativeAuth = join(root, 'native-auth.json');
    scopedAuth = join(root, 'scoped-auth.json');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function writeAuth(path: string, content: string, mtimeMs?: number): void {
    writeFileSync(path, content, { mode: 0o600 });
    if (mtimeMs !== undefined) utimesSync(path, new Date(mtimeMs), new Date(mtimeMs));
  }

  const noWrites = {
    copy: () => { throw new Error('must not copy when the files are in sync'); },
    writeAtomic: () => { throw new Error('must not write when the files are in sync'); },
  };

  it('reports identical files as in sync without touching either', () => {
    writeAuth(nativeAuth, AUTH);
    writeAuth(scopedAuth, AUTH);

    expect(syncScopedAuthCopy(nativeAuth, scopedAuth, noWrites)).toBe('in-sync');
  });

  it('in-sync is reported even when the copy carries a newer mtime (a copy just made)', () => {
    writeAuth(nativeAuth, AUTH, 1_000);
    writeAuth(scopedAuth, AUTH, 2_000);

    expect(syncScopedAuthCopy(nativeAuth, scopedAuth, noWrites)).toBe('in-sync');
  });

  it('adopts the user\'s newer login into the private copy', () => {
    const refreshed = JSON.stringify({ auth_mode: 'chatgpt', tokens: { account_id: 'refreshed' } });
    writeAuth(nativeAuth, refreshed, 2_000);
    writeAuth(scopedAuth, AUTH, 1_000);

    expect(syncScopedAuthCopy(nativeAuth, scopedAuth)).toBe('native-to-scoped');
    expect(readFileSync(scopedAuth, 'utf8')).toBe(refreshed);
    expect(readFileSync(nativeAuth, 'utf8')).toBe(refreshed);
  });

  it('publishes the observer\'s refresh back to the user\'s real file, atomically and without changing its mode or links', () => {
    const refreshed = JSON.stringify({ auth_mode: 'chatgpt', tokens: { account_id: 'observer-refreshed' } });
    writeAuth(nativeAuth, AUTH, 1_000);
    writeAuth(scopedAuth, refreshed, 2_000);

    expect(syncScopedAuthCopy(nativeAuth, scopedAuth)).toBe('scoped-to-native');
    expect(readFileSync(nativeAuth, 'utf8')).toBe(refreshed);
    // The real login must stay a plain file Codex can replace: exactly one
    // link, still 0600 despite the temp-file rename underneath.
    expect(statSync(nativeAuth).nlink).toBe(1);
    expect(statSync(nativeAuth).mode & 0o777).toBe(0o600);
    expect(statSync(scopedAuth).nlink).toBe(1);
    expect(readFileSync(scopedAuth, 'utf8')).toBe(refreshed);
  });

  it('re-provisions a lost private copy without clobbering an existing file', () => {
    writeAuth(nativeAuth, AUTH);

    expect(syncScopedAuthCopy(nativeAuth, scopedAuth)).toBe('native-to-scoped');
    expect(readFileSync(scopedAuth, 'utf8')).toBe(AUTH);
    expect(lstatSync(scopedAuth).isSymbolicLink()).toBe(false);
  });

  it('leaves both sides alone when the user\'s login is gone', () => {
    writeAuth(scopedAuth, AUTH);
    const copy = () => { throw new Error('must not copy from a missing login'); };
    const writeAtomic = () => { throw new Error('must not write from a missing login'); };

    expect(syncScopedAuthCopy(nativeAuth, scopedAuth, { copy, writeAtomic })).toBe('in-sync');
    expect(readFileSync(scopedAuth, 'utf8')).toBe(AUTH);
  });

  it('skips the publish-back when the user\'s login changed again since the decision', () => {
    // A refresh landing between the mtime comparison and the write must win
    // over the observer's copy, so it is not clobbered by older credentials.
    const refreshed = JSON.stringify({ auth_mode: 'chatgpt', tokens: { account_id: 'observer-refreshed' } });
    writeAuth(scopedAuth, refreshed, 2_000);
    writeAuth(nativeAuth, AUTH, 1_000);
    // The first stat of the user's file sees their older login; the re-stat
    // right before the write sees the newer one that landed meanwhile.
    let nativeStats = 0;
    const stat = ((path: string) => {
      if (path !== nativeAuth) return { mtimeMs: 2_000 } as Stats;
      nativeStats += 1;
      return { mtimeMs: nativeStats === 1 ? 1_000 : 3_000 } as Stats;
    });
    const copy = () => { throw new Error('must not copy in the publish-back path'); };
    const writeAtomic = () => { throw new Error('must not clobber the user\'s newer login'); };

    expect(syncScopedAuthCopy(nativeAuth, scopedAuth, { stat, copy, writeAtomic })).toBe('skipped');
  });

  it('adopts the user\'s login on an mtime tie (different contents)', () => {
    // Coarse timestamps can tie; the user's real login wins a tie, never the
    // private copy.
    const refreshed = JSON.stringify({ auth_mode: 'chatgpt', tokens: { account_id: 'refreshed' } });
    writeAuth(nativeAuth, refreshed, 1_000);
    writeAuth(scopedAuth, AUTH, 1_000);

    expect(syncScopedAuthCopy(nativeAuth, scopedAuth)).toBe('native-to-scoped');
    expect(readFileSync(scopedAuth, 'utf8')).toBe(refreshed);
  });
});
