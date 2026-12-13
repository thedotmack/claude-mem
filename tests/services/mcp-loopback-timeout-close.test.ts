import { describe, expect, it, spyOn } from 'bun:test';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { WorkerService } from '../../src/services/worker-service.js';

// The loopback self-check races the connect against a timeout and closed the stdio
// transport only after that race resolved. A timeout threw past the close, so the
// MCP child the transport had spawned kept running with no owner: the self-check
// reported the failure and nothing else knew that process existed.
//
// The probe is a bare prototype object with the two fields the method reads, so the
// test does not start a worker, and the transport's own `close` is the observable.

interface LoopbackProbe {
  mcpClient: { connect(transport: unknown): Promise<void> };
  mcpLoopbackTimeoutMs: number;
  connectMcpLoopback(mcpServerPath: string): Promise<void>;
}

function probeWith(connect: (transport: unknown) => Promise<void>, timeoutMs: number): LoopbackProbe {
  const service = Object.create(WorkerService.prototype) as unknown as LoopbackProbe;
  service.mcpClient = { connect };
  service.mcpLoopbackTimeoutMs = timeoutMs;
  return service;
}

/** Runs `body` with the transport's close spied on, and reports how often it ran. */
async function closeCountDuring(body: () => Promise<void>): Promise<number> {
  const close = spyOn(StdioClientTransport.prototype, 'close').mockResolvedValue(undefined);
  try {
    await body();
    return close.mock.calls.length;
  } finally {
    close.mockRestore();
  }
}

describe('connectMcpLoopback closes the transport on every outcome', () => {
  it('closes it when the connect times out, instead of orphaning the MCP child', async () => {
    const closed = await closeCountDuring(async () => {
      const service = probeWith(() => new Promise<void>(() => {}), 20);

      await expect(service.connectMcpLoopback('/fixture/mcp-server.cjs')).rejects.toThrow('MCP connection timeout');
    });

    expect(closed).toBe(1);
  });

  it('closes it when the connect fails', async () => {
    const closed = await closeCountDuring(async () => {
      const service = probeWith(async () => { throw new Error('spawn ENOENT'); }, 1000);

      await expect(service.connectMcpLoopback('/fixture/mcp-server.cjs')).rejects.toThrow('spawn ENOENT');
    });

    expect(closed).toBe(1);
  });

  it('closes it exactly once when the connect succeeds', async () => {
    const closed = await closeCountDuring(async () => {
      const service = probeWith(async () => {}, 1000);

      await service.connectMcpLoopback('/fixture/mcp-server.cjs');
    });

    expect(closed).toBe(1);
  });

  it('still reports the connect timeout the caller logs', async () => {
    const service = probeWith(() => new Promise<void>(() => {}), 20);

    await expect(service.connectMcpLoopback('/fixture/mcp-server.cjs')).rejects.toThrow('MCP connection timeout');
  });
});
