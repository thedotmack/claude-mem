import { describe, expect, it } from 'bun:test';
import { WorkerService } from '../../src/services/worker-service.js';

describe("Claude's own last result", () => {
  it('survives other providers, and only Claude changes it', () => {
    const worker = Object.create(WorkerService.prototype) as any;

    worker.recordAiInteraction({ success: true, provider: 'codex' });
    expect(worker.claudeLastAnswered).not.toBe(true);

    worker.recordAiInteraction({ success: true, provider: 'claude' });
    worker.recordAiInteraction({ success: false, error: 'unauthenticated', provider: 'openrouter' });
    expect(worker.claudeLastAnswered).toBe(true);

    worker.recordAiInteraction({ success: false, error: 'unauthenticated', provider: 'claude' });
    worker.recordAiInteraction({ success: true, provider: 'codex' });
    expect(worker.claudeLastAnswered).toBe(false);
  });
});
