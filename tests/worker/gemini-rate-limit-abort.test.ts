import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { GEMINI_RPM_LIMITS, GeminiProvider } from '../../src/services/worker/GeminiProvider.js';

describe('GeminiProvider rate-limit queue cancellation', () => {
  const model = 'gemini-flash-lite-latest' as const;
  const oldRpm = GEMINI_RPM_LIMITS[model];
  // 120 RPM gives a 600ms pacing interval. The checks below compare the order of
  // events, not wall-clock bounds, so a busy runner cannot fail them.
  const minimumDelayMs = Math.ceil(60000 / 120) + 100;
  let fetchSpy: ReturnType<typeof spyOn>;
  const fetchTimes: number[] = [];

  beforeEach(() => {
    GEMINI_RPM_LIMITS[model] = 120;
    fetchTimes.length = 0;
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () => {
      fetchTimes.push(Date.now());
      return Response.json({
        candidates: [{ content: { parts: [{ text: '<observations/>' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
      });
    });
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    GEMINI_RPM_LIMITS[model] = oldRpm;
  });

  it('rejects pre-aborted and mid-queue aborted callers before earlier pacing sleepers finish, without breaking later waiters', async () => {
    const provider = new GeminiProvider({} as any, {} as any) as any;
    const config = { apiKey: 'test-key', apiKeys: ['test-key'], model, rateLimitingEnabled: true };
    const history = [{ role: 'user' as const, content: 'hello' }];
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);

    const firstController = new AbortController();
    const queuedAbortController = new AbortController();
    const healthyWaiterController = new AbortController();

    try {
      // Prime lastRequestTime so the next request enters the pacing sleep.
      await provider.query(history, config);
      expect(fetchTimes).toHaveLength(1);

      // Occupy the front of rateLimitQueue for one pacing interval.
      let frontSettled = false;
      const frontRequest = provider.query(history, config, firstController.signal)
        .finally(() => { frontSettled = true; });

      // 1. A pre-aborted caller fails without joining the queue behind frontRequest.
      const preAborted = new AbortController();
      preAborted.abort(new Error('already aborted'));
      await expect(provider.query(history, config, preAborted.signal)).rejects.toThrow('already aborted');
      expect(frontSettled).toBe(false);
      expect(fetchTimes).toHaveLength(1);

      // 2. A caller aborted while queued behind frontRequest rejects before frontRequest is admitted.
      const queuedRequest = provider.query(history, config, queuedAbortController.signal);
      // 3. A healthy caller queued behind the aborted one still succeeds after frontRequest.
      const healthyWaiter = provider.query(history, config, healthyWaiterController.signal);

      // Timers fire in due order, so this abort always runs before the pacing sleep ends.
      setTimeout(() => queuedAbortController.abort(new Error('cancelled while queued')), 20);
      await expect(queuedRequest).rejects.toThrow('cancelled while queued');
      expect(frontSettled).toBe(false);
      expect(fetchTimes).toHaveLength(1);

      const [frontResult, healthyResult] = await Promise.all([frontRequest, healthyWaiter]);
      expect(frontResult.content).toBe('<observations/>');
      expect(healthyResult.content).toBe('<observations/>');

      // Only prime + front + healthy sent HTTP requests, never the two aborted callers,
      // and the healthy waiter still kept a full pacing interval after frontRequest.
      expect(fetchTimes).toHaveLength(3);
      expect(fetchTimes[2] - fetchTimes[1]).toBeGreaterThanOrEqual(minimumDelayMs - 50);

      await new Promise(resolve => setImmediate(resolve));
      expect(unhandled).toEqual([]);
    } finally {
      firstController.abort();
      queuedAbortController.abort();
      healthyWaiterController.abort();
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
