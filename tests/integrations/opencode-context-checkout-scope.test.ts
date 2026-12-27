import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCore } from '../../src/integrations/opencode-plugin/core.js';
import { createV1Hooks } from '../../src/integrations/opencode-plugin/v1.js';

const originalFetch = globalThis.fetch;
const requestedDirectories: string[] = [];

beforeEach(() => {
  requestedDirectories.length = 0;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const directory = new URL(String(input)).searchParams.get('cwd')!;
    requestedDirectories.push(directory);
    return new Response(`Memory for ${directory}`);
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = originalFetch; });

describe('OpenCode memory context checkout ownership', () => {
  it('scopes capture and recall to the checkout when a session changes branches', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'opencode-branch-'));
    const previous = process.env.CLAUDE_MEM_DATA_DIR;
    const sessionID = 'resumed';
    const core = createCore({ directory });
    const reads: unknown[] = [];
    const writes: unknown[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      const data = init?.body ? JSON.parse(String(init.body)) : Object.fromEntries(url.searchParams);
      if (url.pathname.startsWith('/api/sessions/')) {
        writes.push([url.pathname, data.branch, data.commitSha]);
        return Response.json({ ok: true });
      }
      reads.push([url.pathname, data.headRepo, data.headBranch, data.headSha]);
      if (url.pathname === '/api/context/inject') return new Response(data.headBranch ?? 'unscoped');
      if (url.pathname === '/api/context/semantic') return Response.json({ context: data.headBranch ?? 'unscoped' });
      return Response.json({ content: [] });
    }) as typeof fetch;
    try {
      process.env.CLAUDE_MEM_DATA_DIR = directory;
      writeFileSync(join(directory, 'settings.json'), JSON.stringify({ CLAUDE_MEM_SEMANTIC_INJECT: 'true' }));
      const git = join(directory, '.git');
      mkdirSync(join(git, 'refs', 'heads'), { recursive: true });
      const first = 'a'.repeat(40);
      const second = 'b'.repeat(40);
      writeFileSync(join(git, 'refs/heads/topic'), first);
      writeFileSync(join(git, 'refs/heads/main'), second);
      writeFileSync(join(git, 'HEAD'), 'ref: refs/heads/topic');
      await core.captureTool({ sessionID, tool: 'Read', output: 'body' });
      await core.captureAssistantMessage(sessionID, 'done');
      await core.captureSummary(sessionID, { lastAssistantMessage: 'done' });
      const initial = await core.memoryContext(sessionID);
      await core.memoryContext(sessionID);
      core.primeSemanticContext(sessionID, 'Compare the cache strategies');
      const semantic = await core.semanticContext(sessionID);

      writeFileSync(join(git, 'HEAD'), 'ref: refs/heads/main');
      expect(await core.memoryContext(sessionID)).toBe('main');
      expect(await core.semanticContext(sessionID)).toBe('');
      await core.search('cache');
      await core.timeline(1);
      expect([initial, semantic]).toEqual(['topic', 'topic']);
      expect(writes).toEqual([
        ['/api/sessions/observations', 'topic', first],
        ['/api/sessions/observations', 'topic', first],
        ['/api/sessions/summarize', 'topic', first],
      ]);
      expect(reads).toEqual([
        ['/api/context/inject', directory, 'topic', first],
        ['/api/context/semantic', directory, 'topic', first],
        ['/api/context/inject', directory, 'main', second],
        ['/api/search/observations', directory, 'main', second],
        ['/api/timeline', directory, 'main', second],
      ]);
    } finally {
      core.forgetSession(sessionID);
      if (previous === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
      else process.env.CLAUDE_MEM_DATA_DIR = previous;
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('keeps the startup block and the turn recall when the branch gains a commit or another ref moves', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'opencode-commit-'));
    const previous = process.env.CLAUDE_MEM_DATA_DIR;
    const sessionID = 'committing';
    const core = createCore({ directory });
    let startupReads = 0;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const { pathname } = new URL(String(input));
      if (pathname === '/api/context/inject') return new Response(`startup ${++startupReads}`);
      return Response.json({ context: 'recall' });
    }) as typeof fetch;
    try {
      process.env.CLAUDE_MEM_DATA_DIR = directory;
      writeFileSync(join(directory, 'settings.json'), JSON.stringify({ CLAUDE_MEM_SEMANTIC_INJECT: 'true' }));
      const heads = join(directory, '.git', 'refs', 'heads');
      mkdirSync(heads, { recursive: true });
      writeFileSync(join(directory, '.git', 'HEAD'), 'ref: refs/heads/topic');
      writeFileSync(join(heads, 'topic'), 'a'.repeat(40));
      expect(await core.memoryContext(sessionID)).toBe('startup 1');
      core.primeSemanticContext(sessionID, 'Compare the cache strategies');

      writeFileSync(join(heads, 'topic'), 'b'.repeat(40));
      writeFileSync(join(heads, 'other'), 'c'.repeat(40));
      expect(await core.memoryContext(sessionID)).toBe('startup 1');
      expect(await core.semanticContext(sessionID)).toBe('recall');
    } finally {
      core.forgetSession(sessionID);
      if (previous === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
      else process.env.CLAUDE_MEM_DATA_DIR = previous;
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('keeps optional-session V1 system prompts in their own checkout', async () => {
    const alpha = createV1Hooks({ directory: '/projects/context-alpha' });
    const beta = createV1Hooks({ directory: '/projects/context-beta' });
    const alphaOutput = { system: [] as string[] };
    const betaOutput = { system: [] as string[] };

    // OpenCode V1 explicitly permits a system-transform call without a session ID.
    await alpha['experimental.chat.system.transform']({}, alphaOutput);
    await beta['experimental.chat.system.transform']({}, betaOutput);

    expect(alphaOutput.system).toEqual(['Memory for /projects/context-alpha']);
    expect(betaOutput.system).toEqual(['Memory for /projects/context-beta']);
    expect(requestedDirectories).toEqual(['/projects/context-alpha', '/projects/context-beta']);
  });

  it('shares in-flight context only within the same checkout and session', async () => {
    const alpha = createCore({ directory: '/projects/context-flight-alpha' });
    const beta = createCore({ directory: '/projects/context-flight-beta' });
    const results = await Promise.all([
      alpha.memoryContext('ses_shared_flight'),
      beta.memoryContext('ses_shared_flight'),
      alpha.memoryContext('ses_shared_flight'),
    ]);

    expect(results).toEqual([
      'Memory for /projects/context-flight-alpha',
      'Memory for /projects/context-flight-beta',
      'Memory for /projects/context-flight-alpha',
    ]);
    expect(requestedDirectories).toEqual(['/projects/context-flight-alpha', '/projects/context-flight-beta']);
  });

  for (const forget of ['forgetMemoryContext', 'forgetSession'] as const) {
    it(`${forget} refreshes only the calling checkout`, async () => {
      const directory = `/projects/context-forget-${forget}`;
      const alpha = createCore({ directory: `${directory}/alpha` });
      const beta = createCore({ directory: `${directory}/beta` });
      const sessionId = `ses_${forget}`;
      await alpha.memoryContext(sessionId);
      await beta.memoryContext(sessionId);

      alpha[forget](sessionId);
      await beta.memoryContext(sessionId);
      await alpha.memoryContext(sessionId);

      expect(requestedDirectories).toEqual([
        `${directory}/alpha`, `${directory}/beta`, `${directory}/alpha`,
      ]);
    });
  }
});
