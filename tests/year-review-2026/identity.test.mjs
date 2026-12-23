import { test, expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureLocalDeviceIdentity } from '../../src/services/sync/local-device-identity.ts';
import { cloudView } from '../../plugin/skills/2026/scripts/cloud.mjs';

test('the real worker identity boot leaves a local-only installation eligible for the optional offer', () => {
  const root = mkdtempSync(join(tmpdir(), 'year-local-id-'));
  const file = join(root, 'settings.json');
  const db = new Database(':memory:');
  try {
    const writer = ensureLocalDeviceIdentity(db, file);
    expect(JSON.parse(readFileSync(file, 'utf8')).CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID).toBe(writer);
    expect(cloudView(root, Date.now(), {})).toBe('options');
    writeFileSync(
      join(root, 'setup-state.json'),
      JSON.stringify({
        status: 'complete',
        choice: { branch: 'home', memoryBilling: 'existing', chosenAt: new Date().toISOString() },
        installer: { stage: 'home-ready' },
        checkout: null,
      }),
    );
    expect(cloudView(root, Date.now(), {})).toBe('offer');
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
