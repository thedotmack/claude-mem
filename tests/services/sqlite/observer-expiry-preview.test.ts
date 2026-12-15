// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync, symlinkSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { expiryFingerprint } from '../../../src/shared/observer-expiry.js';
import { parseExpiryFingerprints } from '../../../src/services/sqlite/observer-expiry-preview.js';
import { openExpirySnapshot } from '../../../scripts/preview-observer-expiry.js';

it('rejects log content and malformed digests', () => {
  for (const bad of ['', 'raw tool ID', 'a'.repeat(63), 'b'.repeat(64) + ':']) {
    expect(() => parseExpiryFingerprints(bad)).toThrow();
  }
});

it('refuses aliases of the default DB and opens standalone snapshots read-only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'expiry-'));
  try {
    const live = join(dir, 'claude-mem.db');
    writeFileSync(live, '');
    symlinkSync(live, join(dir, 'alias'));
    expect(() => openExpirySnapshot(join(dir, 'alias'))).toThrow();
    const file = join(dir, 'snapshot.db');
    writeFileSync(file, '');
    const db = openExpirySnapshot(file);
    try {
      expect(() => db.run('CREATE TABLE forbidden(id INTEGER)')).toThrow();
    } finally {
      db.close();
    }
    writeFileSync(file + '-wal', '');
    expect(() => openExpirySnapshot(file)).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('previews only unique eligible rows, warns on broader scope and never emits raw data', () => {
  const dir = mkdtempSync(join(tmpdir(), 'expiry-'));
  try {
    const snapshot = join(dir, 'snapshot.db');
    const store = new SessionStore(':memory:');
    const id = store.createSDKSession('sess', 'proj', 'prompt', undefined, 'claude-code');
    try {
      store.saveUserPrompt('sess', 1, 'prompt', id);
      store.saveUserPrompt('sess', 2, '  ', id);
      const insert = store.db.prepare(`INSERT INTO tool_uses (tool_use_id, content_session_id, session_db_id, project, platform_source, tool_name, tool_input, prompt_number, created_at, created_at_epoch)
        VALUES (?, 'sess', ?, 'proj', ?, 'Read', 'SECRET', ?, '2026-01-01T00:00:00Z', 1)`);
      for (const key of ['one', 'extra', 'ambiguous', 'done']) insert.run(key, id, 'claude', 1);
      insert.run('ambiguous', id, 'other', 1);
      insert.run('blank', id, 'claude', 2);
      store.db.run("UPDATE tool_uses SET observation_id=3 WHERE tool_use_id='done'");
      writeFileSync(snapshot, store.db.serialize());
    } finally {
      store.close();
    }
    const fp = (key: string) => expiryFingerprint(id, key);
    writeFileSync(join(dir, 'settings.json'), '{}');
    writeFileSync(join(dir, 'digests'), [fp('one') + ':' + fp('ambiguous'), fp('blank'), fp('done'), fp('one'), fp('missing')].join('\n'));
    const before = readFileSync(snapshot);
    const run = Bun.spawnSync([process.execPath, 'scripts/preview-observer-expiry.ts', '--snapshot', snapshot, '--session', String(id),
      '--settings', join(dir, 'settings.json'), '--fingerprints', join(dir, 'digests')], { env: { ...process.env, CLAUDE_MEM_DATA_DIR: dir } });
    expect(run.stderr.toString()).toContain('additional candidates');
    expect(run.exitCode).toBe(0);
    expect(JSON.parse(run.stdout.toString())).toEqual({
      matchedIds: [1], duplicateFingerprints: 1, missing: 1, ambiguous: 1, excluded: 2, otherManifestCandidates: 2,
    });
    expect(readFileSync(snapshot).equals(before)).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
