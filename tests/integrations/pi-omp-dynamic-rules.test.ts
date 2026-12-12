import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import registerPi from '../../src/integrations/pi-extension/index.js';
import registerOmp from '../../omp/hooks/claude-mem.js';

const cwd = '/work/project';
type Query = { q: string; cwd: string; files?: string[] };
type Handler = (event: any, ctx: any) => any;

for (const host of ['pi', 'omp']) describe(`${host} transient rules`, () => {
  const originalFetch = globalThis.fetch;
  const handlers = new Map<string, Handler>();
  const branch: any[] = [];
  const ctx = { cwd, sessionManager: { getSessionId: () => 'session', getBranch: () => branch } };
  const emit = async (name: string, event = {}) => handlers.get(name)!(event, ctx);
  const queries: Query[] = [];
  let lookup: (query: Query) => Promise<Response>;
  let init: (id: string) => Promise<Response>;

  async function turn(prompt: string) {
    await emit('before_agent_start', { prompt });
    const message = { role: 'user', content: prompt, timestamp: branch.length + 1 };
    branch.push({ type: 'message', id: String(message.timestamp), message });
  }
  async function context(): Promise<string> {
    const user = branch.at(-1).message;
    const result = host === 'pi'
      ? await emit('context_with_system', { messages: [{ role: 'system', content: 'base' }, user] })
      : await emit('context', { messages: [user] });
    return result?.messages[host === 'pi' ? 0 : 1]?.content ?? '';
  }
  const tool = (toolName: string, input: object, extra = {}) =>
    emit('tool_result', { toolName, input, content: 'unrelated.ts', ...extra });

  beforeEach(async () => {
    branch.length = queries.length = 0;
    handlers.clear();
    init = async nativePromptId => Response.json({ nativePromptId, nativePromptCurrent: true, sessionDbId: 1 });
    lookup = async ({ files }) => Response.json({ context: files ? '- use ' + files.join(', ') : '- general' });
    globalThis.fetch = (async (url: RequestInfo | URL, options?: RequestInit) => {
      const body = JSON.parse(String(options?.body ?? '{}'));
      switch (new URL(String(url)).pathname) {
        case '/api/sessions/native-prompt-capability': return Response.json({ nativePromptId: 1, dynamicRules: 1 });
        case '/api/sessions/init': return init(body.nativePromptId);
        case '/api/context/inject': return new Response('memory');
        case '/api/context/rules':
          queries.push(body);
          return lookup(body);
        default: return Response.json({});
      }
    }) as typeof fetch;
    const on = (name: string, handler: Handler) => { handlers.set(name, handler); };
    if (host === 'pi') registerPi({ on, registerTool() {} });
    else registerOmp({ on } as never);
    await emit('session_start');
  });

  afterEach(async () => {
    await emit('session_shutdown');
    // Let OMP's detached summary finish against the mock.
    await new Promise(resolve => setImmediate(resolve));
    globalThis.fetch = originalFetch;
  });

  it('replaces prompt and file matches, including an identical next turn', async () => {
    await turn('continue <private>token</private>');
    expect(await context()).toContain('- general');
    await tool('read', { path: 'a.ts' });
    const repeated = await Promise.all([context(), context()]);
    for (const content of repeated) {
      expect(content).toContain('- use a.ts');
      expect(content).not.toContain('- general');
    }
    await tool('edit', { edits: [{ file_path: 'b.ts' }, { path: 'c.ts' }, { path: 'b.ts' }] });
    const edited = await context();
    expect(edited).toContain('- use b.ts, c.ts');
    expect(edited).not.toContain('a.ts');
    await turn('continue');
    expect(await context()).toContain('- general');
    const prompt = { q: 'continue', cwd };
    expect(queries).toEqual([prompt, { ...prompt, files: ['a.ts'] }, { ...prompt, files: ['b.ts', 'c.ts'] }, prompt]);
  });

  it('clears rules on an unmatched turn and never queries a wholly private prompt', async () => {
    await turn('review');
    expect(await context()).toContain('- general');
    lookup = async () => Response.json({ context: '' });
    await turn('unrelated');
    expect(await context()).not.toContain('Applicable User Rules');
    await turn('<private>hidden</private>');
    await context();
    await tool('read', { path: 'secret.ts' });
    expect(await context()).not.toContain('Applicable User Rules');
    expect(queries).toEqual([{ q: 'review', cwd }, { q: 'unrelated', cwd }]);
  });

  it('uses only actual file arguments even for a single-character prompt', async () => {
    await turn('改');
    await context();
    await tool('write', { path: 'data.ts', content: 'secret.ts' });
    expect(await context()).toContain('- use data.ts');
    await tool('write', { path: 'bad.ts' }, { isError: true });
    expect(await context()).not.toContain('- use');
    await tool('edit', { path: '<private>hidden.ts</private>' });
    await tool('custom', { path: 'fake.ts' });
    expect(await context()).not.toContain('- use');
    expect(queries).toEqual([{ q: '改', cwd, files: ['data.ts'] }]);
  });

  it.each(['private', 'project_excluded'])('waits for init and skips %s turns', async reason => {
    const gate = Promise.withResolvers<Response>();
    init = () => gate.promise;
    await turn('continue');
    const pending = context();
    await new Promise(resolve => setImmediate(resolve));
    expect(queries).toHaveLength(0);
    gate.resolve(Response.json({ skipped: true, reason }));
    await pending;
    await tool('read', { path: 'hidden.ts' });
    expect(await context()).not.toContain('Applicable User Rules');
    expect(queries).toHaveLength(0);
  });

  if (host === 'pi') it('clears cached file matches on an immediate error before the duplicate tool_result', async () => {
    await turn('continue');
    await context();
    await tool('read', { path: 'a.ts' }, { toolCallId: 'first' });
    expect(await context()).toContain('- use a.ts');
    const failure = { toolName: 'read', toolCallId: 'rejected', isError: true };
    await emit('message_end', { message: { role: 'toolResult', ...failure, content: 'invalid path' } });
    expect(await context()).toContain('- general');
    await tool('read', { path: 'b.ts' }, failure);
    expect(await context()).not.toContain('- use a.ts');
    expect(queries.at(-1)).toEqual({ q: 'continue', cwd });
  });

  it('ignores a late match after a file change and after a turn change', async () => {
    await turn('continue');
    await context();
    for (const change of ['file', 'turn']) {
      const started = Promise.withResolvers<void>();
      const delayed = Promise.withResolvers<Response>();
      lookup = async ({ files }) => {
        if (files?.[0] !== 'slow.ts') return Response.json({ context: '- current' });
        started.resolve();
        return delayed.promise;
      };
      await tool('read', { path: 'slow.ts' });
      const stale = context();
      await started.promise;
      if (change === 'file') await tool('write', { path: 'next.ts' });
      else await turn('continue');
      expect(await context()).toContain('- current');
      delayed.resolve(Response.json({ context: '- stale' }));
      expect(await stale).not.toContain('- stale');
      expect(await context()).not.toContain('- stale');
    }
  });

  if (host === 'omp') it('uses the resolved read path and drops directories and URLs', async () => {
    await turn('看');
    await tool('read', { path: 'a.ts:2-8' }, { details: { resolvedPath: '/work/project/a.ts' } });
    expect(await context()).toContain('- use /work/project/a.ts');
    await tool('read', { path: 'src' }, { details: { isDirectory: true } });
    expect(await context()).not.toContain('- use');
    await tool('read', { path: 'https://example.test' }, { details: { kind: 'url' } });
    expect(await context()).not.toContain('- use');
    expect(queries).toEqual([{ q: '看', cwd, files: ['/work/project/a.ts'] }]);
  });
});
