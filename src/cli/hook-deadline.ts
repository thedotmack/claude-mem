// Codex gives PostToolUse five seconds including launch, stdin and final IO.
// Keep 1.5 s for process overhead. Every stage spends the same absolute budget.
export const CODEX_POST_TOOL_USE_BUDGET_MS = 3_500;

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
