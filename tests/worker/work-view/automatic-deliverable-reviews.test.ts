import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHookSpoolDataDir } from '../../helpers/temp-hook-spool.js';
import { copyDeliverableIntoBucket, resolveDeliverablesDir } from '../../../src/shared/deliverables.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { _resetRedactionConfigCache } from '../../../src/utils/redaction.js';
import { stripMemoryTags } from '../../../src/utils/tag-stripping.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { readSharedRecords } from '../../../src/services/work-view/shared-record-store.mjs';
import { isSharedProjectionValue } from '../../../src/services/work-view/shared-projection.mjs';
import { renderReviewStack } from '../../../src/services/work-view/review-stack.js';
import {
  addNextDeliverablePreview,
  admitDeliverableReviews,
  backfillDeliverableReviews,
  decorateLocalDeliverableCards,
  eraseDeliverableReviews,
  safeReviewBucketPath,
} from '../../../src/services/work-view/automatic-deliverable-reviews.js';

let temp: ReturnType<typeof useTempHookSpoolDataDir>;
let store: SessionStore;
const deviceId = 'review-source-laptop';
const settings = SettingsDefaultsManager.getAllDefaults();
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jJXkAAAAASUVORK5CYII=',
  'base64',
);

beforeEach(() => {
  temp = useTempHookSpoolDataDir();
  store = new SessionStore(':memory:');
  store.setLocalSyncDeviceId(deviceId);
});
afterEach(() => {
  store.close();
  temp.restore();
});
function save(name: string, data: string | Buffer, session = 'session-a', project = 'example') {
  const sourcePath = join(temp.dataDir, name);
  writeFileSync(sourcePath, data);
  const copy = copyDeliverableIntoBucket(sourcePath, project);
  return store.recordDeliverable({
    project,
    platformSource: 'claude',
    contentSessionId: session,
    title: name,
    kind: 'file',
    declared: false,
    sourcePath,
    occurredAtEpoch: 10,
    ...copy,
  });
}
const records = () => readSharedRecords(store.db, { deviceId, validateValue: isSharedProjectionValue }).records;
const snapshot = () => renderReviewStack(records().values());
const admit = (ids: number[]) => store.db.transaction(() => admitDeliverableReviews(store, ids, settings)).immediate();

test('a normal worker keeps a single actionable card per immutable file version, and shows its original only on the origin', () => {
  const { id } = save('launch concept.png', png);
  expect(admit([id])).toBeGreaterThan(0);
  expect(admit([id, id])).toBe(0);
  const cards = snapshot().cards;
  expect(cards).toHaveLength(1);
  expect(cards[0].title).toContain('image');
  expect(cards[0].imageData).toBeUndefined();
  expect(cards[0].excerpt).toBe('launch concept.png');
  expect(JSON.stringify([...records().values()])).not.toContain(temp.dataDir);
  const origin = decorateLocalDeliverableCards(store.db, cards);
  expect(origin[0].localSource).toMatch(/^\/api\/deliverables\/1\/launch%20concept-/);
  expect(origin[0].localPreview).toBe(origin[0].localSource);
  expect(cards[0].localSource).toBeUndefined();
  const revised = save('launch concept.png', Buffer.concat([png, Buffer.from([0])]));
  expect(revised.id).not.toBe(id);
  expect(admit([revised.id])).toBeGreaterThan(0);
  expect(snapshot().cards).toHaveLength(2);
});

test('upgrade is incremental, skips deleted or excluded history, survives retries and leaves a foreign symlink out', () => {
  for (let i = 0; i < 14; i++) save('report-' + i + '.md', 'body ' + i);
  save('deleted.md', 'body', 'removed-session');
  store.markSessionDeleted('claude', 'removed-session', null);
  save('excluded.md', 'body', 'other-session', 'private-repo');
  const cfg = { ...settings, CLAUDE_MEM_EXCLUDED_PROJECTS: 'private-repo' };
  expect(backfillDeliverableReviews(store, cfg).more).toBe(true);
  expect(snapshot().cards).toHaveLength(12);
  expect(backfillDeliverableReviews(store, cfg).more).toBe(false);
  expect(snapshot().cards).toHaveLength(14);
  expect(backfillDeliverableReviews(store, cfg)).toEqual({ more: false, changed: 0 });
  mkdirSync(join(temp.dataDir, 'outside'));
  writeFileSync(join(temp.dataDir, 'outside', 'private.png'), png);
  symlinkSync(join(temp.dataDir, 'outside'), join(resolveDeliverablesDir(), 'linked'), 'dir');
  expect(safeReviewBucketPath(join(resolveDeliverablesDir(), 'linked', 'private.png'))).toBeNull();
});

test('file previews can be enabled after original capture and erasing the source also erases its thumbnail', async () => {
  // Use a real decoder-validated PNG, produced in memory without an image fixture.
  const sharp = (await import('sharp')).default;
  const generated = await sharp({ create: { width: 600, height: 300, channels: 3, background: '#e84e22' } })
    .png()
    .toBuffer();
  const { id } = save('design.png', generated);
  admit([id]);
  expect(await addNextDeliverablePreview(store, () => settings)).toEqual({ more: false, changed: 0 });
  const on = { ...settings, CLAUDE_MEM_REVIEW_STACK_IMAGE_PREVIEWS: 'true' };
  expect((await addNextDeliverablePreview(store, () => on)).changed).toBeGreaterThan(0);
  expect(snapshot().cards[0].imageData).toStartWith('data:image/webp;base64,');
  expect((await addNextDeliverablePreview(store, () => on)).changed).toBe(0);
  store.db
    .transaction(() => {
      eraseDeliverableReviews(store, 'claude', 'session-a');
      store.db.query('DELETE FROM deliverables WHERE id=?').run(id);
    })
    .immediate();
  expect(snapshot().cards).toEqual([]);
  expect(
    [...records().values()].filter((row) => ['stack-card', 'stack-part'].includes(row.kind) && !row.deleted),
  ).toHaveLength(0);
});

test('local source URLs cannot put a protected filename back into a redacted card', () => {
  const saved = {
    enabled: process.env.CLAUDE_MEM_REDACT_ENABLED,
    patterns: process.env.CLAUDE_MEM_REDACT_CUSTOM_PATTERNS,
  };
  try {
    process.env.CLAUDE_MEM_REDACT_ENABLED = 'true';
    process.env.CLAUDE_MEM_REDACT_CUSTOM_PATTERNS = JSON.stringify([{ name: 'file-test', regex: 'HIDDEN_REVIEW' }]);
    _resetRedactionConfigCache();
    admit([save('HIDDEN_REVIEW.png', png).id]);
    const result = decorateLocalDeliverableCards(
      store.db,
      renderReviewStack(records().values(), { redactText: stripMemoryTags }).cards.map((card) => ({
        ...card,
        localSource: '/api/deliverables/1/HIDDEN_REVIEW.png',
        localPreview: '/api/deliverables/1/HIDDEN_REVIEW.png',
      })),
    );
    expect(result[0].localSource).toBeUndefined();
    expect(result[0].localPreview).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('HIDDEN');
  } finally {
    if (saved.enabled === undefined) delete process.env.CLAUDE_MEM_REDACT_ENABLED;
    else process.env.CLAUDE_MEM_REDACT_ENABLED = saved.enabled;
    if (saved.patterns === undefined) delete process.env.CLAUDE_MEM_REDACT_CUSTOM_PATTERNS;
    else process.env.CLAUDE_MEM_REDACT_CUSTOM_PATTERNS = saved.patterns;
    _resetRedactionConfigCache();
  }
});

test('existing cloud media is reused only for verified matching output bytes in the same session', () => {
  const id = '99999999-7777-4444-8888-123456789abc';
  const sessionDbId = store.createSDKSession('session-a', 'example', 'Make a graphic');
  const { id: first } = save('approved.png', png);
  const { id: other } = save('other-session.png', png, 'session-b');
  const { id: different } = save('different.png', Buffer.concat([png, Buffer.from([1])]));
  store.db
    .query(
      "INSERT INTO media_events(event_key,session_db_id,platform,event_identity,created_at) VALUES('image',?,'claude-code','image',1)",
    )
    .run(sessionDbId);
  store.db
    .query(
      "INSERT INTO media_attachments(id,replay_key,provenance,recipe,state,created_at,upload_state) VALUES(?,'image',?,'screenshot-v1','ready',1,'uploaded')",
    )
    .run(id, JSON.stringify({ source_sha256: store.getDeliverable(first)!.sha256 }));
  store.db.query("INSERT INTO media_event_refs(event_key,attachment_id,label) VALUES('image',?,'image')").run(id);
  const configured = {
    ...settings,
    CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'fixture',
    CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'fixture',
    CLAUDE_MEM_CLOUD_SYNC_HUB_URL: 'https://sync.example',
    CLAUDE_MEM_MEDIA_CAPTURE_ENABLED: 'true',
  };
  store.db.transaction(() => admitDeliverableReviews(store, [first, other, different], configured)).immediate();
  const cards = snapshot().cards;
  expect(cards.find((card) => card.excerpt === 'approved.png')!.preview).toBe(
    'https://cmem.ai/api/work-view/media/' + id + '/llm',
  );
  expect(cards.filter((card) => card.preview)).toHaveLength(1);
  expect(cards.every((card) => card.imageData === undefined)).toBe(true);
});

test('historical turn privacy applies when migrating an already recorded row', () => {
  const sessionId = store.createSDKSession('session-a', 'example', 'Work on a graphic');
  store.saveUserPrompt('session-a', 1, '', sessionId, undefined, undefined, 1);
  save('private-output.png', png);
  expect(backfillDeliverableReviews(store, settings).changed).toBe(0);
  expect(snapshot().cards).toEqual([]);
});

test('a captured file rounds into the next unit instead of reading as 1024 KiB', () => {
  const mib = 1024 * 1024;
  // Rounding 1048575 bytes to whole KiB would print "1024 KiB", a name no unit ladder should reach
  // while the very next byte prints "1.0 MiB". Each card is found by the file it names, so one
  // card's size can never stand in for another's.
  const sizes = new Map<string, number>();
  for (const [name, bytes] of [
    ['almost-a-mib.md', mib - 1],
    ['exactly-a-mib.md', mib],
    ['half-a-kib.md', 1536],
    ['one-byte.md', 1],
  ] as const) {
    sizes.set(name, bytes);
    admit([save(name, Buffer.alloc(bytes, 'a')).id]);
  }
  const cards = snapshot().cards;
  const what = (name: string) => cards.find((card) => card.excerpt === name)?.what ?? '';
  expect(what('almost-a-mib.md')).toContain('is 1.0 MiB and');
  expect(what('exactly-a-mib.md')).toContain('is 1.0 MiB and');
  expect(what('half-a-kib.md')).toContain('is 2 KiB and');
  expect(what('one-byte.md')).toContain('is 1 byte and');
  expect(cards.map((card) => card.what).filter((text) => text.includes('1024 KiB'))).toEqual([]);
  expect(cards).toHaveLength(sizes.size);
});
