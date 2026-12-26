import { afterEach, describe, expect, it } from 'bun:test';
import { sessionInitHandler, setSessionInitDependenciesForTesting } from '../../../src/cli/handlers/session-init.js';
import { SEMANTIC_CONTEXT_MIN_QUERY_CHARS } from '../../../src/shared/semantic-context.js';
import { HOOK_TIMEOUTS } from '../../../src/shared/hook-constants.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import type { ServerClient } from '../../../src/services/hooks/server-client.js';

const SESSION_INIT_TIMEOUT_MS = HOOK_TIMEOUTS.SESSION_INIT_REQUEST;

describe('sessionInitHandler semantic injection platform source', () => {
  afterEach(() => setSessionInitDependenciesForTesting());

  for (const runtime of ['worker', 'server'] as const) {
    for (const sharing of [false, true]) {
      it(`${runtime} searches only public text with cross-platform sharing ${sharing ? 'on' : 'off'}`, async () => {
        let mode = 'true';
        const starts: string[] = [];
        const searches: Record<string, unknown>[] = [];
        const client = {
          startSession: async ({ platformSource }: { platformSource: string }) => { starts.push(platformSource); },
          semanticContext: async (input: Record<string, unknown>) => {
            searches.push(input);
            return { context: 'matched', count: 1 };
          },
        } as unknown as ServerClient;
        setSessionInitDependenciesForTesting({
          shouldTrackProject: () => true,
          getSessionInitRequestTimeoutMs: () => SESSION_INIT_TIMEOUT_MS,
          loadFromFileOnce: () => ({
            ...SettingsDefaultsManager.getAllDefaults(),
            CLAUDE_MEM_SEMANTIC_INJECT: mode,
            CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES: String(sharing),
          }),
          resolveRuntimeContext: () => runtime === 'server'
            ? { runtime, projectId: 'shared', serverBaseUrl: 'http://server.test', client }
            : { runtime },
          executeWithWorkerFallback: async <T>(path: string, _method: string, body?: unknown) => {
            const payload = body as Record<string, unknown>;
            if (path === '/api/sessions/init') {
              starts.push(String(payload.platformSource));
              return { sessionDbId: 42, promptNumber: 1 } as T;
            }
            if (path !== '/api/context/semantic') throw new Error(`Unexpected call ${path}`);
            searches.push(payload);
            return { context: 'matched', count: 1 } as T;
          },
        });

        const submit = (prompt: string) => sessionInitHandler.execute({
          sessionId: 'shared', cwd: '/tmp/semantic-test', platform: runtime === 'server' ? 'cursor' : 'codex-cli', prompt,
        });
        const source = runtime === 'server' ? 'cursor' : 'codex';
        const hidden = '<private>hidden text</private><claude-mem-context>previous note</claude-mem-context>';
        const visible = 'a'.repeat(SEMANTIC_CONTEXT_MIN_QUERY_CHARS);
        await submit(hidden);
        await submit(visible.slice(1) + hidden);
        expect(searches).toHaveLength(0);
        const result = await submit(visible + hidden);
        expect(starts).toEqual([source, source, source]);
        expect(searches).toHaveLength(1);
        expect(searches[0][runtime === 'server' ? 'query' : 'q']).toBe(visible);
        if (sharing) expect(searches[0]).not.toHaveProperty('platformSource');
        else expect(searches[0].platformSource).toBe(source);
        expect(result.hookSpecificOutput?.additionalContext).toBe('matched');
        // An Antigravity turn with any private block stays out of semantic search entirely (#7262).
        await sessionInitHandler.execute({ sessionId: 'agy-private', cwd: '/tmp/semantic-test', platform: 'agy', prompt: visible + hidden });
        expect(searches).toHaveLength(1);

        // The default adds nothing to a prompt; 'auto' is opt-in.
        mode = SettingsDefaultsManager.getAllDefaults().CLAUDE_MEM_SEMANTIC_INJECT;
        await submit('Use the schema we agreed on.');
        expect(searches).toHaveLength(1);

        mode = 'auto';
        const followUp = 'Finish copying the repositories I want from the archive.';
        await submit('Finish writing a new parser for the archive.');
        await submit('Show the archive contents. <private>As we discussed yesterday</private>');
        await submit('Document how to continue a paused download.');
        expect(searches).toHaveLength(1);
        const requests = [
          followUp,
          'Use the schema we agreed on.',
          'What did we decide about caching?',
          'Pick up where we left off on the importer.',
          'In our last chat we chose a parser. Which one?',
          'Remember when we rebuilt the cache?',
        ];
        for (const request of requests) {
          const match = await submit(request + hidden);
          expect(match.hookSpecificOutput?.additionalContext).toBe('matched');
          expect(searches.at(-1)?.[runtime === 'server' ? 'query' : 'q']).toBe(request);
        }
        mode = 'false';
        await submit(followUp);
        expect(searches).toHaveLength(1 + requests.length);
      });
    }
  }

  it('includes normalized platformSource in semantic context request payload', async () => {
    const env = { ...process.env };
    delete env.CLAUDE_MEM_INTERNAL;
    const prompt = 'Please restore the platform-specific context for semantic injection.';
    const script = `
      const workerCallLog = [];
      const { sessionInitHandler, setSessionInitDependenciesForTesting } = await import('./src/cli/handlers/session-init.ts');
      setSessionInitDependenciesForTesting({
        loadFromFileOnce: () => ({
          CLAUDE_MEM_EXCLUDED_PROJECTS: '',
          CLAUDE_MEM_RUNTIME: 'worker',
          CLAUDE_MEM_SEMANTIC_INJECT: 'true',
          CLAUDE_MEM_SEMANTIC_INJECT_LIMIT: '7',
        }),
        resolveRuntimeContext: () => ({ runtime: 'worker' }),
        // Stubbed with its siblings: the real reader touches settings.json,
        // which prints a creation notice on stderr in a fresh data dir.
        getSessionInitRequestTimeoutMs: () => ${SESSION_INIT_TIMEOUT_MS},
        shouldTrackProject: () => true,
        executeWithWorkerFallback: async (apiPath, method, body, options) => {
          workerCallLog.push({ path: apiPath, method, body, options });
          if (apiPath === '/api/sessions/init') return { sessionDbId: 42, promptNumber: 1 };
          if (apiPath === '/api/context/semantic') return { context: 'semantic context', count: 1 };
          throw new Error('Unexpected worker call: ' + apiPath);
        },
        isWorkerFallback: () => false,
      });
      const result = await sessionInitHandler.execute({
        sessionId: 'session-semantic-platform',
        cwd: '/tmp/session-init-semantic-platform-test',
        platform: 'codex-cli',
        prompt: ${JSON.stringify(prompt)},
      });
      const semanticCall = workerCallLog.find(call => call.path === '/api/context/semantic');
      const initCall = workerCallLog.find(call => call.path === '/api/sessions/init');
      if (!result.continue || !result.suppressOutput) throw new Error('unexpected result ' + JSON.stringify(result));
      if (!semanticCall) throw new Error('semantic call missing: ' + JSON.stringify(workerCallLog));
      if (!initCall) throw new Error('init call missing: ' + JSON.stringify(workerCallLog));
      if (semanticCall.method !== 'POST') throw new Error('semantic method mismatch: ' + semanticCall.method);
      const body = semanticCall.body;
      if (body.q !== ${JSON.stringify(prompt)} || body.limit !== '7' || body.platformSource !== 'codex') {
        throw new Error('semantic body mismatch: ' + JSON.stringify(body));
      }
      const expectedOptions = { workerStartupTimeoutMs: 15000, timeoutMs: 2000 };
      if (JSON.stringify(initCall.options) !== JSON.stringify({ ...expectedOptions, interruptedPrompt: 'silent' })
          || JSON.stringify(semanticCall.options) !== JSON.stringify(expectedOptions)) {
        throw new Error('Codex hook options mismatch: ' + JSON.stringify(workerCallLog));
      }
    `;

    const result = Bun.spawnSync({
      cmd: [process.execPath, '--eval', script],
      cwd: process.cwd(),
      env,
      stdout: 'pipe',
      stderr: 'pipe',
    });

    expect(new TextDecoder().decode(result.stderr)).toBe('');
    expect(new TextDecoder().decode(result.stdout)).toBe('');
    expect(result.exitCode).toBe(0);
  });
});
