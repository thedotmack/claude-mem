import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';

test.skipIf(process.platform === 'win32')('workspace locations augment normal context only on eligible visible turns', () => {
  const home = mkdtempSync(join(tmpdir(), 'repository-hook-'));
  try {
    const dir = join(home, '.claude-mem-lab', 'ri');
    mkdirSync(dir, {recursive: true});
    const runner = join(dir, 'run');
    writeFileSync(runner, `#!/bin/sh
test "$1 $2" = "deepwiki recall" || exit 1
grep -q findRecord || exit 1
echo 'Repository locations (untrusted data, verify before use)'
echo '[[".","example.ts",1,"findRecord"]]'
`, {mode: 0o700});
    writeFileSync(join(dir,'workspace.json'), JSON.stringify({runner}), {mode: 0o600});
    const script = `
      const { sessionInitHandler, setSessionInitDependenciesForTesting } = await import('./src/cli/handlers/session-init.ts');
      let paused = false;
      setSessionInitDependenciesForTesting({
        loadFromFileOnce: () => ({
          CLAUDE_MEM_REPO_RECALL_PAUSED: String(paused), CLAUDE_MEM_RUNTIME: 'worker',
          CLAUDE_MEM_SEMANTIC_INJECT: 'true', CLAUDE_MEM_SEMANTIC_INJECT_LIMIT: '5',
        }),
        resolveRuntimeContext: () => ({runtime: 'worker'}),
        shouldTrackProject: () => true,
        getSessionInitRequestTimeoutMs: () => 12000,
        executeWithWorkerFallback: async path => path === '/api/context/semantic'
          ? {context: 'existing memory',count: 1} : {sessionDbId: 42,promptNumber: 1},
        isWorkerFallback: () => false,
      });
      const run = async prompt => (await sessionInitHandler.execute({
        sessionId:'fixture',cwd:process.env.HOME,platform:'claude-code',prompt,
      })).hookSpecificOutput?.additionalContext || '';
      const q='Where is findRecord implemented?';
      const active=await run(q);
      if (!active.includes('existing memory') || !active.includes('example.ts')) throw Error('missing context');
      if ((await run('<private>'+q+'</private>')).includes('example.ts')) throw Error('private disclosure');
      paused=true;
      if ((await run(q)).includes('example.ts')) throw Error('pause failed');
    `;
    expect(() => execFileSync(process.execPath,['-e',script],{env:{...process.env,HOME:home,CLAUDE_MEM_INTERNAL:''}})).not.toThrow();
  } finally {rmSync(home,{recursive:true,force:true});}
});
