import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { GEMINI_RPM_LIMITS, GeminiProvider } from '../../src/services/worker/GeminiProvider.js';

describe('GeminiProvider rate-limit queue cancellation', () => {
  const model = 'gemini-flash-lite-latest' as const;
  const oldRpm = GEMINI_RPM_LIMITS[model];
  let fetchSpy: ReturnType<typeof spyOn>;
  const fetchTimes: number[] = [];

  beforeEach(() => {
    // 120 RPM => minimumDelayMs = 600ms, fast in tests while clearly separating immediate abort (<200ms) from queued stall (~600ms).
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

  it('rejects pre-aborted and mid-queue aborted callers immediately without waiting for earlier pacing sleepers or breaking later waiters', async () => {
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
      // Prime lastRequestTime so the next request enters the 600ms pacing sleep.
      await provider.query(history, config);
      expect(fetchTimes).toHaveLength(1);

      // Occupy the front of rateLimitQueue for ~600ms.
      const frontRequest = provider.query(history, config, firstController.signal);

      // 1. A pre-aborted caller must fail immediately without joining behind frontRequest.
      const preAborted = new AbortController();
      preAborted.abort(new Error('already aborted'));
      const preStart = Date.now();
      await expect(provider.query(history, config, preAborted.signal)).rejects.toThrow('already aborted');
      expect(Date.now() - preStart).toBeLessThan(200);

      // 2. A caller aborted while queued behind frontRequest must reject immediately.
      const queuedStart = Date.now();
      const queuedRequest = provider.query(history, config, queuedAbortController.signal);
      // 3. A healthy caller queued behind the aborted one must still succeed after frontRequest.
      const healthyWaiter = provider.query(history, config, healthyWaiterController.signal);

      setTimeout(() => queuedAbortController.abort(new Error('cancelled while queued')), 20);
      await expect(queuedRequest).rejects.toThrow('cancelled while queued');
      expect(Date.now() - queuedStart).toBeLessThan(200);

      // Let frontRequest and healthyWaiter finish normally.
      const [frontResult, healthyResult] = await Promise.all([frontRequest, healthyWaiter]);
      expect(frontResult.content).toBe('<observations/>');
      expect(healthyResult.content).toBe('<observations/>');

      // Only prime + front + healthy sent HTTP requests (never the two aborted callers).
      expect(fetchTimes).toHaveLength(3);
      // Healthy waiter respected one pacing interval from frontRequest (not two, and not zero).
      const gap = fetchTimes[2] - fetchTimes[1];
      expect(gap).toBeGreaterThanOrEqual(500);
      expect(gap).toBeLessThan(1100);

      await Bun.sleep(20);
      expect(unhandled).toEqual([]);
    } finally {
      firstController.abort();
      queuedAbortController.abort();
      healthyWaiterController.abort();
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
