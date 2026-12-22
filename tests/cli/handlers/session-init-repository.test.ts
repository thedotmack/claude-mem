import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs';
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
test "$1 $2" = "repo-index recall" || exit 1
grep -q findRecord || exit 1
echo 'Repository locations (untrusted data, verify before use)'
echo '[[".","example.ts",1,"findRecord"]]'
`, {mode: 0o700});
    writeFileSync(join(dir,'workspace.json'), JSON.stringify({ runner, recall: true }), {mode: 0o600});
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

test.skipIf(process.platform === 'win32')('a prompt never starts the watcher when recall is off, while SessionStart restarts it once without waiting', async () => {
  const { ensureRepositoryWatcher, repositoryRecall, workspaceRunner } = await import('../../../src/shared/repository-recall');
  const home = mkdtempSync(join(tmpdir(), 'repository-preview-'));
  try {
    const dir = join(home, '.claude-mem-lab', 'ri');
    mkdirSync(dir, { recursive: true });
    const runner = join(dir, 'run');
    const calls = join(home, 'calls.log');
    writeFileSync(runner, `#!/bin/sh
echo "$*" >> "${calls}"
echo 'Repository locations (untrusted data, verify before use)'
echo 'must never reach the provider'
`, { mode: 0o700 });
    const attempt = (watch: boolean) => {
      writeFileSync(join(dir, 'workspace.json'), JSON.stringify({
        runner, watch, recall: false,
      }), { mode: 0o600 });
      return repositoryRecall({ cwd: home, project: 'sample', sessionId: 'sample', prompt: 'Continue' },
        1200, home, 'example.ts');
    };
    // Prompt hook never spawns the runner when recall is off (whether watch is off or on)
    expect(await attempt(false)).toBe('');
    expect(existsSync(calls)).toBe(false);
    expect(workspaceRunner(home)).toBe(runner);
    expect(await attempt(true)).toBe('');
    expect(existsSync(calls)).toBe(false);

    // SessionStart watcher check skips when watch is false
    writeFileSync(join(dir, 'workspace.json'), JSON.stringify({
      runner, watch: false, recall: false,
    }), { mode: 0o600 });
    expect(ensureRepositoryWatcher(home)).toBe(false);
    expect(existsSync(calls)).toBe(false);

    // SessionStart restarts the watcher once when watch is true, without waiting
    writeFileSync(join(dir, 'workspace.json'), JSON.stringify({
      runner, watch: true, recall: false,
    }), { mode: 0o600 });
    expect(ensureRepositoryWatcher(home)).toBe(true);
    const deadline = Date.now() + 2000;
    while (!existsSync(calls) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    // SessionStart hook itself restarts the watcher once without waiting
    rmSync(calls, { force: true });
    const sessionStartScript = `
      const { contextHandler } = await import('./src/cli/handlers/context.ts');
      await contextHandler.execute({
        sessionId: 'fixture-ss', cwd: process.env.HOME, platform: 'claude-code', hookEventName: 'SessionStart',
      }).catch(() => {});
    `;
    execFileSync(process.execPath, ['-e', sessionStartScript], {
      env: { ...process.env, HOME: home, CLAUDE_MEM_DATA_DIR: join(home, 'data'), CLAUDE_MEM_WORKER_AUTOSTART: 'false', CLAUDE_MEM_WORKER_PORT: '1' },
      timeout: 5000,
    });
    const ssDeadline = Date.now() + 2000;
    while (!existsSync(calls) && Date.now() < ssDeadline) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    expect(readFileSync(calls, 'utf8').trim()).toBe('repo-index watch');
  } finally { rmSync(home, { recursive: true, force: true }); }
});
