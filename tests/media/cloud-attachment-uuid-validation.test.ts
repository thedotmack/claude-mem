import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MediaCloudClient } from '../../src/services/media/cloud.js';

const validId = '11111111-1111-4111-8111-111111111111';
const nonUuidIds = [
  '../escape',
  'not-a-uuid',
  '${id}/extra',
  '11111111-1111-4111-8111-111111111111extra',
  '',
];

function capturingClient() {
  let lastUrl: string | undefined;
  const client = new MediaCloudClient({
    baseUrl: 'https://media.test',
    token: 'test',
    fetchImpl: ((url: string, _init: RequestInit) => {
      lastUrl = url;
      return new Response('ok', { status: 200 });
    }) as unknown as typeof fetch,
  });
  return { client, capturedUrl: () => lastUrl };
}

test('deleteAttachment refuses a non-UUID id without sending a request', async () => {
  const { client, capturedUrl } = capturingClient();
  for (const bad of nonUuidIds) {
    const result = await client.deleteAttachment(bad);
    assert.deepEqual(result, { kind: 'final', code: 'invalid_manifest' });
    assert.equal(capturedUrl(), undefined, `deleteAttachment must not request for id ${bad}`);
  }
});

test('describe refuses a non-UUID id without sending a request', async () => {
  const { client, capturedUrl } = capturingClient();
  for (const bad of nonUuidIds) {
    const result = await client.describe(bad);
    assert.deepEqual(result, { kind: 'final', code: 'invalid_manifest' });
    assert.equal(capturedUrl(), undefined, `describe must not request for id ${bad}`);
  }
});

test('readVariant refuses a non-UUID id without sending a request', async () => {
  const { client, capturedUrl } = capturingClient();
  const variant = { sha256: '0'.repeat(64), width: 1, height: 1, byteLength: 0, mimeType: 'image/webp' as const };
  for (const bad of nonUuidIds) {
    const result = await client.readVariant(bad, 'viewer', variant);
    assert.deepEqual(result, { kind: 'final', code: 'invalid_manifest' });
    assert.equal(capturedUrl(), undefined, `readVariant must not request for id ${bad}`);
  }
});

test('a valid UUID id still reaches the network', async () => {
  const variant = { sha256: '0'.repeat(64), width: 1, height: 1, byteLength: 0, mimeType: 'image/webp' as const };
  const calls: Array<[string, (client: MediaCloudClient) => Promise<unknown>]> = [
    [`/${validId}`, client => client.deleteAttachment(validId)],
    [`/${validId}`, client => client.describe(validId)],
    [`/${validId}/viewer`, client => client.readVariant(validId, 'viewer', variant)],
  ];
  for (const [path, call] of calls) {
    // A fresh client each time, so one call's URL cannot satisfy the next assertion.
    const { client, capturedUrl } = capturingClient();
    await call(client);
    assert.ok(capturedUrl()?.endsWith(path), `expected a request to ${path}`);
  }
});
