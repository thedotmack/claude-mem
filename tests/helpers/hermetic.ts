import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';

/** Resolve symlinks and case when the path exists; otherwise resolve lexically. */
function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** True when `candidate` is outside every root, compared at a path boundary. */
export function isOutsideTempRoots(candidate: string, roots: string[]): boolean {
  const target = canonical(candidate);
  return roots.every(root => {
    const base = canonical(root);
    const prefix = base.endsWith(sep) ? base : base + sep;
    return target !== base && !target.startsWith(prefix);
  });
}

/**
 * A scratch folder outside the allowed roots (the system temp roots by
 * default). A test that proves a path is refused as "outside the checkout and
 * the temp folders" cannot use mkdtemp under tmpdir(): when the checkout
 * itself lives under /tmp, every path under it is an allowed temp path and the
 * refusal never happens. The caller removes the returned directory; the
 * `~/.claude-mem-test-runs` parent is left in place, empty.
 */
export function outsideTempDir(prefix: string, roots: string[] = [tmpdir(), '/tmp']): string {
  const base = join(homedir(), '.claude-mem-test-runs');
  if (!isOutsideTempRoots(base, roots)) {
    throw new Error(`outsideTempDir: ${base} is inside a system temp root`);
  }
  mkdirSync(base, { recursive: true });
  return mkdtempSync(join(base, `${prefix}-`));
}

/**
 * git init that does not depend on the operator's init.templatedir: a template
 * without info/exclude leaves .git/info/exclude missing, and tests that read or
 * write it fail with ENOENT for a reason unrelated to the code under test.
 */
export function initGitRepo(dir: string): void {
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const info = join(dir, '.git', 'info');
  const exclude = join(info, 'exclude');
  if (!existsSync(exclude)) {
    mkdirSync(info, { recursive: true });
    writeFileSync(exclude, '');
  }
}
