import { lstat, readlink, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, parse, resolve, sep } from 'node:path';

function expandLeadingTilde(filePath: string): string {
  if (filePath === '~') return homedir();
  if (filePath.startsWith('~/') || filePath.startsWith('~\\')) {
    return join(homedir(), filePath.slice(2));
  }
  return filePath;
}

async function realHomeDirectory(): Promise<string> {
  try {
    return await realpath(homedir());
  } catch {
    return resolve(homedir()); // a missing home cannot be a workspace realpath'd above
  }
}

/**
 * Most symlinks followed while resolving one missing path. It is Linux's
 * MAXSYMLINKS (macOS stops at 32), so a chain the OS would refuse with ELOOP
 * is refused here too instead of looping.
 */
const MAX_SYMLINK_HOPS = 40;

/**
 * The physical path of `filePath` when the leaf (or an ancestor) does not
 * exist yet: realpath of the deepest existing ancestor, with the missing tail
 * appended. A symlink in an existing ancestor therefore still resolves
 * outside its lexical parent, and a dangling symlink (one whose target does
 * not exist) is followed to where it points: a lexical fallback would call
 * either "inside" whenever the link itself sits under the workspace root.
 */
async function physicalPathOf(filePath: string, hops = 0): Promise<string> {
  try {
    return await realpath(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  const parent = dirname(filePath);
  if (parent === filePath) return filePath;
  const physicalParent = await physicalPathOf(parent, hops);
  const leaf = join(physicalParent, basename(filePath));
  let isLink = false;
  try {
    isLink = (await lstat(leaf)).isSymbolicLink();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  if (!isLink) return leaf;
  if (hops >= MAX_SYMLINK_HOPS) {
    throw Object.assign(new Error(`Too many symbolic links resolving ${filePath}`), { code: 'ELOOP' });
  }
  return physicalPathOf(resolve(physicalParent, await readlink(leaf)), hops + 1);
}

/**
 * Resolve a caller-supplied path and refuse anything that escapes the workspace.
 *
 * smart_unfold / smart_outline / smart_search used to `resolve()` the argument
 * with no containment check, so an MCP call could read ~/.ssh/id_rsa (and any
 * other file the OS user can read). path.resolve() is lexical only — it does
 * not follow symlinks — so both sides are realpath'd before the comparison.
 * Missing targets resolve through their deepest existing ancestor (see
 * physicalPathOf) so the caller still gets a natural ENOENT, without a
 * symlink in an existing ancestor escaping the check.
 *
 * @see thedotmack/claude-mem#3861
 */
export async function resolveWithinWorkspace(
  filePath: string,
  workspaceCwd: string = process.cwd(),
): Promise<string> {
  if (typeof filePath !== 'string' || filePath.trim().length === 0) {
    throw new Error('file_path is required');
  }

  const root = await realpath(resolve(workspaceCwd));
  // A workspace at the filesystem root (/ or C:\) is no project: a stdio MCP
  // server whose client launched it from / and sent no roots ends up here.
  // Accepting it would let these tools read every file on the disk (#3861).
  if (root === parse(root).root) {
    throw new Error(
      `MCP file tools are off because this MCP server's workspace is the filesystem root (${root}). ` +
      'Start the MCP client from a project directory, or have it send MCP roots (or the X-Claude-Mem-Cwd header over HTTP).',
    );
  }
  // The home directory itself is no project either: every dotfile and
  // credential the user owns (~/.ssh, ~/.aws) sits inside it. Compared after
  // realpath on both sides, so a link that points at home is refused too.
  if (root === await realHomeDirectory()) {
    throw new Error(
      `MCP file tools are off because this MCP server's workspace is your home directory (${root}). ` +
      'Start the MCP client from a project directory, or have it send MCP roots (or the X-Claude-Mem-Cwd header over HTTP).',
    );
  }
  const lexicallyResolved = resolve(root, expandLeadingTilde(filePath));
  const resolved = await physicalPathOf(lexicallyResolved);

  if (resolved !== root && !resolved.startsWith(root + sep)) {
    throw new Error(
      `Access denied: "${filePath}" resolves outside the workspace (${root}). ` +
      'MCP file tools can only read files within the current project.',
    );
  }

  return resolved;
}

/**
 * What a search path names: a directory to walk, or one file in its directory.
 * smart_search would read anything else as an empty directory, which looks like no match.
 */
export async function resolveSearchTarget(target: string, shownPath: string): Promise<{ rootDir: string; onlyFile?: string }> {
  let found;
  try {
    found = await stat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    throw new Error(`No such file or directory: ${shownPath}`);
  }
  return found.isDirectory() ? { rootDir: target } : { rootDir: dirname(target), onlyFile: target };
}
