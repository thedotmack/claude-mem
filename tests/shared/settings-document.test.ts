import { describe, expect, it, setSystemTime } from 'bun:test';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import {
  classifySettingsDocument,
  ensureSettingsDocument,
  updateSettingsDocument,
} from '../../src/shared/settings-document.js';

const tempFile = (value?: string): string => {
  const dir = mkdtempSync(join(tmpdir(), 'settings-document-'));
  const path = join(dir, 'settings.json');
  if (value !== undefined) writeFileSync(path, value);
  return path;
};

describe('settings document boundary', () => {
  it('classifies flat, nested, mixed, and unrelated env documents', () => {
    expect(classifySettingsDocument({ CLAUDE_MEM_MODEL: 'flat' })).toBe('flat');
    expect(classifySettingsDocument({ env: { CLAUDE_MEM_MODEL: 'nested' } })).toBe('nested');
    // An env block holding claude-mem's keys is where they live; root copies
    // beside it are the old viewer's stale (masked) writes.
    expect(classifySettingsDocument({ CLAUDE_MEM_MODEL: 'root', env: { CLAUDE_MEM_MODEL: 'nested' } })).toBe('nested');
    // An env block without claude-mem's keys is Claude Code's own.
    expect(classifySettingsDocument({ CLAUDE_MEM_MODEL: 'root', env: { CLAUDE_CODE_MAX_OUTPUT_TOKENS: '8192' } })).toBe('flat');
    expect(classifySettingsDocument({ env: { CLAUDE_CODE_USE_BEDROCK: '1' } })).toBe('flat');
    expect(classifySettingsDocument({ env: { PATH: '/bin' }, hooks: [] })).toBe('flat');
  });

  it('drops the stale root copies an old viewer left beside a wrapped document, never merging them', () => {
    const path = tempFile(JSON.stringify({
      theme: 'dark',
      CLAUDE_MEM_OPENROUTER_API_KEY: '****',
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: '',
      env: { CLAUDE_MEM_OPENROUTER_API_KEY: 'sk-or-v1-real', CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'sync-token' },
    }));

    expect(updateSettingsDocument(path, { CLAUDE_MEM_MODEL: 'new' }).status).toBe('updated');

    // A write mirrors the legacy key it found, so the canonical spelling joins
    // it; the legacy key itself is kept.
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      theme: 'dark',
      env: {
        CLAUDE_MEM_OPENROUTER_API_KEY: 'sk-or-v1-real',
        CLAUDE_MEM_OPENROUTER_SLOT_API_KEY: 'sk-or-v1-real',
        CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'sync-token',
        CLAUDE_MEM_MODEL: 'new',
      },
    });
  });

  it('writes at the root of a flat document and leaves the Claude Code env block beside it alone', () => {
    const path = tempFile(JSON.stringify({ CLAUDE_MEM_MODEL: 'old', env: { CLAUDE_CODE_MAX_OUTPUT_TOKENS: '8192' } }));

    updateSettingsDocument(path, { CLAUDE_MEM_MODEL: 'new' });

    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ CLAUDE_MEM_MODEL: 'new', env: { CLAUDE_CODE_MAX_OUTPUT_TOKENS: '8192' } });
  });

  it('refuses invalid existing bytes and never rewrites them', () => {
    const path = tempFile('{"env":');
    const before = readFileSync(path, 'utf8');
    expect(updateSettingsDocument(path, { CLAUDE_MEM_MODEL: 'new' }).status).toBe('refused');
    expect(readFileSync(path, 'utf8')).toBe(before);
  });

  it('preserves complete documents and uses explicit missing-file seeds', () => {
    const path = tempFile(JSON.stringify({ env: { CLAUDE_MEM_MODEL: 'old' }, hooks: ['keep'] }));
    expect(updateSettingsDocument(path, { CLAUDE_MEM_MODEL: 'new' }).status).toBe('updated');
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ env: { CLAUDE_MEM_MODEL: 'new' }, hooks: ['keep'] });

    const missing = tempFile();
    expect(ensureSettingsDocument(missing, { callerSeed: true }).status).toBe('created');
    expect(JSON.parse(readFileSync(missing, 'utf8'))).toEqual({ callerSeed: true });
  });

  it('quarantines an unreadable file only when asked (installer), keeping its bytes', () => {
    const path = tempFile('{"CLAUDE_MEM_MODEL":"old"');
    const result = updateSettingsDocument(path, { CLAUDE_MEM_MODEL: 'new' }, {}, undefined, { quarantineCorrupt: true });
    expect(result.status).toBe('created');
    expect(result.quarantinedTo).toMatch(/settings\.json\.corrupt-\d+$/);
    expect(readFileSync(result.quarantinedTo!, 'utf8')).toBe('{"CLAUDE_MEM_MODEL":"old"');
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ CLAUDE_MEM_MODEL: 'new' });
  });

  it('gives a second quarantine in the same millisecond its own name instead of replacing the first', () => {
    setSystemTime(new Date('2026-09-30T12:00:00.000Z'));
    try {
      const path = tempFile('{"first":');
      const first = updateSettingsDocument(path, { CLAUDE_MEM_MODEL: 'a' }, {}, undefined, { quarantineCorrupt: true });
      writeFileSync(path, '{"second":');
      const second = updateSettingsDocument(path, { CLAUDE_MEM_MODEL: 'b' }, {}, undefined, { quarantineCorrupt: true });

      expect(first.status).toBe('created');
      expect(second.status).toBe('created');
      expect(second.quarantinedTo).not.toBe(first.quarantinedTo);
      expect(readFileSync(first.quarantinedTo!, 'utf8')).toBe('{"first":');
      expect(readFileSync(second.quarantinedTo!, 'utf8')).toBe('{"second":');
    } finally {
      setSystemTime();
    }
  });

  it('writes settings.json owner-only, including a previously world-readable file', () => {
    if (process.platform === 'win32') return;
    const created = tempFile();
    ensureSettingsDocument(created, { CLAUDE_MEM_MODEL: 'seed' });
    expect(statSync(created).mode & 0o777).toBe(0o600);

    const existing = tempFile(JSON.stringify({ CLAUDE_MEM_MODEL: 'old' }));
    chmodSync(existing, 0o644);
    updateSettingsDocument(existing, { CLAUDE_MEM_MODEL: 'new' });
    expect(statSync(existing).mode & 0o777).toBe(0o600);
  });

  it('moves the quarantined bytes back when the fresh write fails, so readers still find the file', () => {
    const path = tempFile('{"CLAUDE_MEM_MODEL":"old"');
    // A BigInt cannot be serialized, so the replacement write throws after the quarantine.
    const result = updateSettingsDocument(path, {}, {}, target => { target.CLAUDE_MEM_BAD = BigInt(1); }, { quarantineCorrupt: true });

    expect(result.status).toBe('refused');
    expect(result.quarantinedTo).toBeUndefined();
    expect(readFileSync(path, 'utf8')).toBe('{"CLAUDE_MEM_MODEL":"old"');
    expect(readdirSync(dirname(path))).toEqual(['settings.json']);
  });

  it('writes into the env block of a wrapped document and keeps its root peers', () => {
    const path = tempFile(JSON.stringify({ theme: 'dark', env: { CLAUDE_MEM_MODEL: 'old', KEEP: 'yes' } }));
    updateSettingsDocument(path, {}, {}, target => { target.CLAUDE_MEM_MODEL = 'new'; });
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ theme: 'dark', env: { CLAUDE_MEM_MODEL: 'new', KEEP: 'yes' } });
  });
});

describe('settings document openrouter slot boundary', () => {
  it('writes the canonical slot key when an update uses the legacy spelling', () => {
    const path = tempFile();
    expect(updateSettingsDocument(path, { CLAUDE_MEM_OPENROUTER_API_KEY: 'sk-or-new' }).status).toBe('created');

    const written = JSON.parse(readFileSync(path, 'utf8'));
    expect(written).toMatchObject({ CLAUDE_MEM_OPENROUTER_SLOT_API_KEY: 'sk-or-new' });
    expect(written).not.toHaveProperty('CLAUDE_MEM_OPENROUTER_API_KEY');
  });

  it('writes the canonical value when an update carries both spellings', () => {
    const path = tempFile();
    updateSettingsDocument(path, {
      CLAUDE_MEM_OPENROUTER_MODEL: 'legacy/model',
      CLAUDE_MEM_OPENROUTER_SLOT_MODEL: 'canonical/model',
    });

    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ CLAUDE_MEM_OPENROUTER_SLOT_MODEL: 'canonical/model' });
  });

  it('canonicalizes a new document seed without losing a legacy seed value', () => {
    const path = tempFile();
    expect(updateSettingsDocument(path, {}, { CLAUDE_MEM_OPENROUTER_API_KEY: 'sk-or-seed' }).status).toBe('created');

    const written = JSON.parse(readFileSync(path, 'utf8'));
    expect(written).toEqual({ CLAUDE_MEM_OPENROUTER_SLOT_API_KEY: 'sk-or-seed' });
    expect(written).not.toHaveProperty('CLAUDE_MEM_OPENROUTER_API_KEY');
  });

  it('canonicalizes the ensureSettingsDocument seed', () => {
    const path = tempFile();
    expect(ensureSettingsDocument(path, { CLAUDE_MEM_OPENROUTER_MODEL: 'legacy/model' }).status).toBe('created');

    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ CLAUDE_MEM_OPENROUTER_SLOT_MODEL: 'legacy/model' });
  });

  it('keeps an existing legacy key and adds the canonical copy on update', () => {
    const path = tempFile(JSON.stringify({ CLAUDE_MEM_OPENROUTER_API_KEY: 'sk-or-existing' }));

    expect(updateSettingsDocument(path, { CLAUDE_MEM_MODEL: 'new' }).status).toBe('updated');

    const written = JSON.parse(readFileSync(path, 'utf8'));
    expect(written.CLAUDE_MEM_OPENROUTER_API_KEY).toBe('sk-or-existing');
    expect(written.CLAUDE_MEM_OPENROUTER_SLOT_API_KEY).toBe('sk-or-existing');
    expect(written.CLAUDE_MEM_MODEL).toBe('new');
  });

  it('canonicalizes a legacy-only file even when the update carries no value', () => {
    const path = tempFile(JSON.stringify({ CLAUDE_MEM_OPENROUTER_MODEL: 'legacy/model' }));

    expect(updateSettingsDocument(path, {}).status).toBe('updated');

    // The mirror is added; the legacy key is retained, never removed.
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      CLAUDE_MEM_OPENROUTER_MODEL: 'legacy/model',
      CLAUDE_MEM_OPENROUTER_SLOT_MODEL: 'legacy/model',
    });
  });

  it('mirrors a legacy key that a mutate callback writes', () => {
    const path = tempFile(JSON.stringify({}));

    updateSettingsDocument(path, {}, {}, target => { target.CLAUDE_MEM_OPENROUTER_APP_NAME = 'legacy-app'; });

    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      CLAUDE_MEM_OPENROUTER_APP_NAME: 'legacy-app',
      CLAUDE_MEM_OPENROUTER_SLOT_APP_NAME: 'legacy-app',
    });
  });
});
