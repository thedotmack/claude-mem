// claude-mem registers the Codex PostToolUse hook with `timeout: 5`
// (scripts/build-hooks.js, which carries the measurement). Codex kills the
// hook at that limit, launch, stdin and final IO included. Change both values
// together.
export const CODEX_POST_TOOL_USE_HOOK_TIMEOUT_MS = 5_000;
// Keep 1.5 s of that timeout for process overhead. Every stage spends the
// same absolute budget.
export const CODEX_POST_TOOL_USE_BUDGET_MS = CODEX_POST_TOOL_USE_HOOK_TIMEOUT_MS - 1_500;

export async function withinHookDeadline<T>(deadlineAt: number | undefined, run: () => Promise<T>): Promise<T | undefined> {
  if (deadlineAt === undefined) return run();
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), remaining); }),
      run(),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
