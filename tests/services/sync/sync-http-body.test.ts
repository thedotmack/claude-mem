import { describe, expect, it } from 'bun:test';
import { ResponseBodyTooLargeError } from '../../../src/shared/capped-error-body.js';
import {
  MAX_SYNC_ERROR_BODY_BYTES,
  readSyncErrorBody,
  readSyncJson,
} from '../../../src/services/sync/http-body.js';

/**
 * The sync hub is a remote origin, and the client parses what it sends. A
 * bounded read is the difference between "a hostile or broken hub makes the
 * worker allocate a gigabyte" and "the pull fails and is retried".
 */

const streamOf = (chunks: string[]): Response =>
  new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    }),
  );

describe('a sync hub response is read under a cap', () => {
  it('parses a JSON body that stays under the cap', async () => {
    const body = { epoch: '7', ops: [], head_seq: '7', more: false };
    expect(await readSyncJson<typeof body>(new Response(JSON.stringify(body)), 4096)).toEqual(body);
  });

  it('refuses a JSON body past the cap instead of buffering it', async () => {
    const response = streamOf(['{"ops":["', 'x'.repeat(4096), '"]}']);

    const refusal = await readSyncJson(response, 1024).catch((error: unknown) => error);
    // The pull loop asks for a smaller page on this type, and on nothing else.
    expect(refusal).toBeInstanceOf(ResponseBodyTooLargeError);
    expect(String(refusal)).toContain('exceeds the 1024 byte cap');
  });

  it('keeps the head of a failed response and cancels the rest', async () => {
    const response = streamOf(['e'.repeat(MAX_SYNC_ERROR_BODY_BYTES), 'tail that never arrives']);

    const body = await readSyncErrorBody(response);

    expect(body).toHaveLength(MAX_SYNC_ERROR_BODY_BYTES);
  });
});