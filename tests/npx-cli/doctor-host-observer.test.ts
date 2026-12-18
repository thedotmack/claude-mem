import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { probeHostObserverPort } from '../../src/npx-cli/cmem-memory-credentials.js'

const originalFetch = globalThis.fetch;

beforeEach(() => {
  globalThis.fetch = originalFetch;
})

afterEach(() => {
  globalThis.fetch = originalFetch;
})

describe('host observer port probe', () => {
  it('probeHostObserverPort calls fetch for /v1/models when probing', async () => {
    const urls: string[] = [];
    globalThis.fetch = async (url: string | URL) => {
      urls.push(String(url));
      return {
        ok: true,
        status: 200,
        json: async () => ({ object: 'list', data: [{ id: 'model-1' }] }),
      } as Response;
    };
    const status = await probeHostObserverPort(12345);
    expect(urls.some(u => u.includes('/v1/models'))).toBe(true);
    expect(['observer', 'occupied', 'free']).toContain(status);
  })

  it('probeHostObserverPort falls back to /v1/chat/completions when /v1/models is not OpenAI-shaped', async () => {
    const urls: string[] = [];
    globalThis.fetch = async (url: string | URL) => {
      urls.push(String(url));
      return {
        ok: true,
        status: 200,
        json: async () => ({ not: 'openai' }),
      } as Response;
    };
    const status = await probeHostObserverPort(12345);
    expect(urls.some(u => u.includes('/v1/chat/completions'))).toBe(true);
    expect(['free', 'occupied']).toContain(status);
  })

  it('probeHostObserverPort treats connection refused gracefully', async () => {
    globalThis.fetch = async () => {
      throw new Error('connection refused');
    };
    const status = await probeHostObserverPort(12345);
    expect(['free', 'occupied']).toContain(status);
  })
})
