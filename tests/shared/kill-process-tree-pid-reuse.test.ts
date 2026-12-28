import { describe, it, expect, afterAll, afterEach, beforeEach, mock, spyOn } from 'bun:test';
import { spawn, execFileSync } from 'child_process';

// Capture the real module before mock.module mutates the live namespace, and
// re-register it in afterAll — bun's mock.module is process-global and
// mock.restore() does NOT undo it (same discipline as the chroma suite).
import * as realProcessIdentity from '../../src/shared/process-identity.js';
const realIdentitySnapshot = { ...realProcessIdentity };

/**
 * Forces the identity verdict for specific PIDs so the reuse branch is
 * DETERMINISTIC. A genuine PID-reuse race cannot be reproduced reliably
 * in-process (PID assignment is the kernel's to choose), and a harness that
 * spins until the number wraps would be slow and flaky in the primary suite.
 * Overriding the decision function exercises the same production branch
 * without gambling on the scheduler.
 */
const forcedReuse = new Set<number>();

/**
 * Simulates a PROBE landing on a different process than the enumeration saw —
 * i.e. the PID was reassigned between discovery and token capture. Any
 * captureProcessStartToken() call for this PID returns the replacement's
 * token, and identity comparisons are judged against that same value, exactly
 * as they would be if the number really had been reissued.
 */
const probeSeesReplacement = new Map<number, string>();

/**
 * PIDs whose start token stops being readable after this many successful
 * hasMatchingProcessStartToken checks (0 = never readable).
 */
const tokenReadableChecks = new Map<number, number>();

mock.module('../../src/shared/process-identity.js', () => ({
  ...realIdentitySnapshot,
  hasMatchingProcessStartToken: (pid: number, token: string) => {
    const remaining = tokenReadableChecks.get(pid);
    if (remaining === 0) return false;
    if (remaining !== undefined) tokenReadableChecks.set(pid, remaining - 1);
    return realIdentitySnapshot.hasMatchingProcessStartToken(pid, token);
  },
  captureProcessStartToken: (pid: number) =>
    probeSeesReplacement.get(pid) ?? realIdentitySnapshot.captureProcessStartToken(pid),
  isSameProcess: (pid: number, token: string | null) => {
    if (forcedReuse.has(pid)) return false;
    const replacement = probeSeesReplacement.get(pid);
    if (replacement !== undefined) {
      if (token === null) return true;
      return token === replacement;
    }
    return realIdentitySnapshot.isSameProcess(pid, token);
  },
}));

const { killProcessTree } = await import('../../src/shared/kill-process-tree.js');
const { isPidAlive } = await import('../../src/supervisor/process-registry.js');

const isPosix = process.platform !== 'win32';
const strays: number[] = [];

function settle(ms = 500): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitUntil(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await settle(50);
  }
  return predicate();
}

/** Direct children of `pid`, or [] when it has none (yet). */
function directChildrenOf(pid: number): number[] {
  try {
    const out = execFileSync('pgrep', ['-P', String(pid)], { encoding: 'utf-8', timeout: 5_000 });
    return out.split('\n').map(l => Number.parseInt(l.trim(), 10)).filter(n => Number.isFinite(n) && n > 0);
  } catch {
    // pgrep exits 1 when nothing matched.
    return [];
  }
}

/** Polls until `pid` has a direct child; returns it. Fails loud if it never does. */
async function waitForDirectChild(pid: number, excluding: ReadonlySet<number> = new Set()): Promise<number> {
  let found: number | undefined;
  const appeared = await waitUntil(() => {
    found = directChildrenOf(pid).find(candidate => !excluding.has(candidate));
    return found !== undefined;
  }, 10_000);
  if (!appeared || found === undefined) throw new Error(`fixture: no new direct child of ${pid} appeared`);
  return found;
}

/**
 * A root whose DIRECT CHILD ignores SIGTERM.
 *
 * The child has to survive the graceful pass to be observable at the union
 * pass — that union is the only place a stale PID is signalled, so it is the
 * only place the identity check can be seen to matter.
 *
 * The returned childPid is the direct child specifically, resolved via
 * `pgrep -P`. collectDescendantPids returns leaves-FIRST, so its [0] is the
 * child's own transient `sleep`, which dies to the plain SIGTERM pass no matter
 * what the identity check decides — targeting that would make both assertions
 * below pass for the wrong reason.
 *
 * Ready once the child has spawned its first `sleep`: `trap` precedes the loop,
 * so a loop iteration proves SIGTERM is already ignored. The loop sleeps
 * briefly so a fresh iteration (a new `sleep` child) is quick to observe.
 */
async function spawnTermProofChild(): Promise<{ rootPid: number; childPid: number }> {
  const child = spawn(
    '/bin/sh',
    ['-c', `/bin/sh -c "trap '' TERM; while :; do sleep 0.05; done" & wait`],
    { stdio: 'ignore' }
  );
  const rootPid = child.pid!;
  strays.push(rootPid);
  const childPid = await waitForDirectChild(rootPid);
  await waitForDirectChild(childPid);
  return { rootPid, childPid };
}

/**
 * A root whose direct child is a plain `sleep` — it dies to the INITIAL signal
 * in either mode (SIGTERM in graceful, SIGKILL in immediate). That makes the
 * initial-signal guard observable: skipped means it is still alive afterwards,
 * because nothing else in the run will signal it.
 */
async function spawnTermKillableChild(): Promise<{ rootPid: number; childPid: number }> {
  const child = spawn('/bin/sh', ['-c', 'sleep 300 & wait'], { stdio: 'ignore' });
  const rootPid = child.pid!;
  strays.push(rootPid);
  return { rootPid, childPid: await waitForDirectChild(rootPid) };
}

/**
 * Every real signal (not the signal-0 liveness probe) sent through
 * process.kill during the test. Proves a skipped target was never signalled at
 * all, instead of waiting a fixed interval for a death that should not come.
 * killProcessTree has no other way to signal on POSIX.
 */
let killSpy: ReturnType<typeof spyOn<typeof process, 'kill'>>;

function signalsSentTo(pid: number): Array<string | number> {
  return killSpy.mock.calls
    .filter(([target, signal]) => target === pid && signal !== 0)
    .map(([, signal]) => signal ?? 'SIGTERM');
}

beforeEach(() => {
  killSpy = spyOn(process, 'kill');
});

afterEach(() => {
  killSpy.mockRestore();
  forcedReuse.clear();
  probeSeesReplacement.clear();
  tokenReadableChecks.clear();
});

afterAll(async () => {
  for (const pid of strays) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  }
  mock.module('../../src/shared/process-identity.js', () => realIdentitySnapshot);
});

describe.if(isPosix)('killProcessTree revalidates descendant identity before SIGKILL', () => {
  // Only the GRACEFUL path is asserted here, and that is not an omission:
  // immediate mode SIGKILLs the pre-scan set in its first pass.

  it('kills a descendant whose identity is UNCHANGED', async () => {
    const { rootPid, childPid: termProof } = await spawnTermProofChild();

    // Sanity: it must actually be TERM-proof, or this proves nothing.
    // It cannot fork another loop iteration without first surviving the TERM.
    const childrenBeforeTerm = new Set(directChildrenOf(termProof));
    process.kill(termProof, 'SIGTERM');
    await waitForDirectChild(termProof, childrenBeforeTerm);
    expect(isPidAlive(termProof)).toBe(true);

    // No forced reuse: identity matches, so the union pass must SIGKILL it.
    await killProcessTree(rootPid);

    const died = await waitUntil(() => !isPidAlive(termProof), 10_000);
    expect(died).toBe(true);
  }, 30_000);
});

describe.if(isPosix)('killProcessTree revalidates identity before the INITIAL signal', () => {
  // The delayed escalation was guarded first; this covers the first signal,
  // which fires right after enumeration. That gap is not free — capturing a
  // token spawns `ps` per PID on macOS — so a PID can be reissued inside it.

  for (const mode of ['graceful', 'immediate'] as const) {
    const opts = mode === 'immediate' ? { signalMode: 'immediate' as const } : {};

    it(`[${mode}] SKIPS a descendant whose PID was reused since enumeration`, async () => {
      const { rootPid, childPid: bystander } = await spawnTermKillableChild();
      expect(isPidAlive(bystander)).toBe(true);

      forcedReuse.add(bystander);

      await killProcessTree(rootPid, opts);
  
      // Never signalled: the initial pass skipped it on identity, and the
      // union pass skips it for the same reason.
      expect(signalsSentTo(bystander)).toEqual([]);
      expect(isPidAlive(bystander)).toBe(true);

      try { process.kill(bystander, 'SIGKILL'); } catch { /* fine */ }
    }, 30_000);
  }
});

describe.if(isPosix)('killProcessTree refuses a ROOT whose PID was reused', () => {
  // Guards the shape behind P1 #4: a root PID captured before an await (the
  // MCP transport close) and force-killed afterwards. On a mismatch nothing
  // may happen at all — no root signal, and no descendant enumeration either,
  // since those children belong to the replacement.

  it('kills the tree when the root token still matches', async () => {
    const { rootPid, childPid: child } = await spawnTermKillableChild();
    const token = realIdentitySnapshot.captureProcessStartToken(rootPid);

    await killProcessTree(rootPid, { expectedStartToken: token });

    expect(await waitUntil(() => !isPidAlive(rootPid), 10_000)).toBe(true);
    expect(await waitUntil(() => !isPidAlive(child), 10_000)).toBe(true);
  }, 30_000);

  it('is a complete no-op when the root token differs', async () => {
    const { rootPid, childPid: child } = await spawnTermKillableChild();

    await killProcessTree(rootPid, { expectedStartToken: 'stale-token-from-a-dead-process' });

    // Root untouched AND its children never enumerated or signalled.
    expect(signalsSentTo(rootPid)).toEqual([]);
    expect(isPidAlive(rootPid)).toBe(true);
    expect(signalsSentTo(child)).toEqual([]);
    expect(isPidAlive(child)).toBe(true);

    try { process.kill(rootPid, 'SIGKILL'); } catch { /* fine */ }
    try { process.kill(child, 'SIGKILL'); } catch { /* fine */ }
  }, 30_000);
});

describe.if(isPosix)('killProcessTree is root-safe BY DEFAULT, with no token passed', () => {
  // The structural fix. Root identity used to be opt-in via
  // expectedStartToken, so any call site that omitted it reopened the reuse
  // hole — which is why successive review rounds each found another one.
  // killProcessTree now captures the root's token itself at entry and
  // revalidates before every signal, so omitting the option is safe.
  //
  // These call killProcessTree(pid) with NO options at all, which is the
  // shape ~11 of the 13 real call sites use.

  it('kills the tree when the root identity is intact (no token passed)', async () => {
    const { rootPid, childPid: child } = await spawnTermKillableChild();

    await killProcessTree(rootPid);

    expect(await waitUntil(() => !isPidAlive(rootPid), 10_000)).toBe(true);
    expect(await waitUntil(() => !isPidAlive(child), 10_000)).toBe(true);
  }, 30_000);

  it('does NOT signal a reused root when no token was passed', async () => {
    const { rootPid, childPid: child } = await spawnTermKillableChild();

    // The root's PID now names an unrelated process. Pre-fix this was
    // unguarded whenever the caller omitted expectedStartToken, so the root
    // (and via taskkill /T on Windows, its whole subtree) was terminated.
    forcedReuse.add(rootPid);

    await killProcessTree(rootPid);

    expect(signalsSentTo(rootPid)).toEqual([]);
    expect(isPidAlive(rootPid)).toBe(true);
    // Descendants are not enumerated from a reused root either — they would
    // be the replacement's children.
    expect(signalsSentTo(child)).toEqual([]);
    expect(isPidAlive(child)).toBe(true);

    try { process.kill(rootPid, 'SIGKILL'); } catch { /* fine */ }
    try { process.kill(child, 'SIGKILL'); } catch { /* fine */ }
  }, 30_000);
});

describe.if(isPosix)('killProcessTree with requireStartToken needs a readable, matching token', () => {
  // By default an unknown token counts as a match. A caller whose only proof of
  // ownership is the heartbeat cannot afford that.
  async function expectNoSignals(expectedStartToken: string | null | undefined, readableChecks?: number) {
    const { rootPid, childPid } = await spawnTermKillableChild();
    const token = expectedStartToken === undefined
      ? realIdentitySnapshot.captureProcessStartToken(rootPid)
      : expectedStartToken;
    if (readableChecks !== undefined) tokenReadableChecks.set(rootPid, readableChecks);

    await killProcessTree(rootPid, { expectedStartToken: token, requireStartToken: true });

    expect(signalsSentTo(rootPid)).toEqual([]);
    expect(signalsSentTo(childPid)).toEqual([]);
    for (const pid of [rootPid, childPid]) {
      try { process.kill(pid, 'SIGKILL'); } catch { /* fine */ }
    }
  }

  it('kills the tree when every token matches', async () => {
    const { rootPid, childPid } = await spawnTermKillableChild();
    const token = realIdentitySnapshot.captureProcessStartToken(rootPid);

    await killProcessTree(rootPid, { expectedStartToken: token, requireStartToken: true });

    expect(await waitUntil(() => !isPidAlive(rootPid) && !isPidAlive(childPid), 10_000)).toBe(true);
  }, 30_000);

  it('sends no signal when the expected token is missing', () => expectNoSignals(null), 30_000);

  it('sends no signal when the current token is unreadable', () => expectNoSignals(undefined, 0), 30_000);

  it('sends no signal, to the root or its children, when the token becomes unreadable during descendant discovery',
    () => expectNoSignals(undefined, 1), 30_000);

  it('skips a descendant whose token is unreadable', async () => {
    const { rootPid, childPid } = await spawnTermKillableChild();
    const token = realIdentitySnapshot.captureProcessStartToken(rootPid);
    tokenReadableChecks.set(childPid, 0);

    await killProcessTree(rootPid, { expectedStartToken: token, requireStartToken: true });

    expect(signalsSentTo(childPid)).toEqual([]);
    expect(await waitUntil(() => !isPidAlive(rootPid), 10_000)).toBe(true);
    try { process.kill(childPid, 'SIGKILL'); } catch { /* fine */ }
  }, 30_000);
});

describe.if(isPosix)('descendant identity comes from the discovering observation', () => {
  // The failure this guards is worse than missing a reuse: enumerate-then-probe
  // could bind a descendant to the REPLACEMENT's token and then have the later
  // check compare that replacement against itself, match, and certify an
  // unrelated process as a legitimate kill target.
  //
  // The reassignment interval itself is kernel-timed and cannot be driven
  // deterministically. What CAN be driven is its observable consequence: make
  // every probe for one PID report a different process than the process table
  // did. Under enumerate-then-probe the stored token IS the replacement's, so
  // the comparison matches and the process is signalled. Sourcing identity from
  // the discovering read makes the two disagree, so it is skipped.

  it('does NOT signal a descendant whose probe disagrees with the table read', async () => {
    const { rootPid, childPid: bystander } = await spawnTermKillableChild();
    expect(isPidAlive(bystander)).toBe(true);

    probeSeesReplacement.set(bystander, 'token-of-an-unrelated-replacement-process');

    await killProcessTree(rootPid);

    expect(signalsSentTo(bystander)).toEqual([]);
    expect(isPidAlive(bystander)).toBe(true);

    try { process.kill(bystander, 'SIGKILL'); } catch { /* fine */ }
  }, 30_000);
});
