import { lstatSync, readdirSync, statSync } from 'fs';
import { join } from 'path';

// 1.5 s keeps doctor responsive: measuring the reference cache (seven claude-mem
// entries, ~675 MB, plus one plugin version) took under 1 s; past the deadline
// the measurement returns null and doctor renders "size unavailable" instead of hanging.
export const DEFAULT_SIZE_BUDGET_MS = 1_500;

export function measureDirectoryBytes(
  root: string,
  options: { timeoutMs?: number; now?: () => number } = {},
): number | null {
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? DEFAULT_SIZE_BUDGET_MS;
  const deadline = now() + timeoutMs;
  try {
    if (!statSync(root).isDirectory()) return null;
    let total = 0;
    const stack: string[] = [root];
    while (stack.length > 0) {
      if (now() > deadline) return null;
      const dir = stack.pop()!;
      for (const name of readdirSync(dir)) {
        if (now() > deadline) return null;
        const full = join(dir, name);
        const st = lstatSync(full);
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) stack.push(full);
        else if (st.isFile()) total += st.size;
      }
    }
    return total;
  } catch {
    return null;
  }
}
