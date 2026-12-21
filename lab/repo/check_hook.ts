/** Run from a disposable HOME prepared by test_continuity.py. The worker response is a fixture. */
import {
  sessionInitHandler,
  setSessionInitDependenciesForTesting,
} from '../../src/cli/handlers/session-init';
import { offeredRepositoryPaths } from '../../src/shared/repository-recall';
import { join } from 'node:path';

const home = process.env.HOME!;
const cwd = join(home, 'demo');
let paused = false;
let semantic = 'Ordinary memory from the worker';
const deps = {
  loadFromFileOnce: () => ({
    CLAUDE_MEM_REPO_RECALL_PAUSED: String(paused), CLAUDE_MEM_RUNTIME: 'worker',
    CLAUDE_MEM_SEMANTIC_INJECT: 'true', CLAUDE_MEM_SEMANTIC_INJECT_LIMIT: '5',
  }),
  resolveRuntimeContext: () => ({ runtime: 'worker' }),
  shouldTrackProject: () => true,
  getSessionInitRequestTimeoutMs: () => 12000,
  executeWithWorkerFallback: async (path: string) => path === '/api/context/semantic'
    ? { context: semantic, count: 1 } : { sessionDbId: 42, promptNumber: 1 },
  isWorkerFallback: () => false,
};
setSessionInitDependenciesForTesting(deps as unknown as Parameters<typeof setSessionInitDependenciesForTesting>[0]);
async function run(prompt: string, sessionId: string) {
  const result = await sessionInitHandler.execute({ sessionId, cwd, platform: 'claude-code', prompt });
  return result.hookSpecificOutput?.additionalContext || '';
}
const first = await run('Why cursor pagination again?', 'fresh-one');
if (!first.includes('adapter.py') || !first.includes(semantic) || !first.includes('Past work on this topic')) {
  throw new Error('Missing ordinary or scoped evidence');
}
if (first.includes('Preserve cursor') || first.includes(home)) throw new Error('Unapproved source details');
if ((await run('Why cursor pagination again?', 'fresh-one')).includes('adapter.py')) throw new Error('Repeated packet');
if (!(await run('Why cursor pagination again?', 'fresh-two')).includes('adapter.py')) throw new Error('Different session suppressed');
if ((await run('<private>cursor pagination</private>', 'fresh-three')).includes('adapter.py')) throw new Error('Private prompt');
semantic = 'Known file adapter.py at line 1';
if (offeredRepositoryPaths(semantic).length !== 1) throw new Error('Invalid duplicate filter');
const overlapping=await run('Where is renderDashboard defined?', 'fresh-four');
if (!overlapping.includes(semantic) || overlapping.includes('Repository locations')) throw new Error('Repeated visible path');
semantic = 'Ordinary memory from the worker';
paused = true;
if ((await run('Why cursor pagination again?', 'fresh-five')).includes('adapter.py')) throw new Error('Pause failed');
console.log('hook checks passed');
