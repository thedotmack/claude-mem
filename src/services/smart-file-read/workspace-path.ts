import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, parse, resolve, sep } from 'node:path';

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
 * Resolve a caller-supplied path and refuse anything that escapes the workspace.
 *
 * smart_unfold / smart_outline / smart_search used to `resolve()` the argument
 * with no containment check, so an MCP call could read ~/.ssh/id_rsa (and any
 * other file the OS user can read). path.resolve() is lexical only — it does
 * not follow symlinks — so both sides are realpath'd before the comparison.
 * Missing targets fall back to the lexical path so the caller still gets a
 * natural ENOENT, but only after the lexical path itself is known not to escape.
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
  let resolved: string;
  try {
    resolved = await realpath(lexicallyResolved);
  } catch {
    resolved = lexicallyResolved;
  }

  if (resolved !== root && !resolved.startsWith(root + sep)) {
    throw new Error(
      `Access denied: "${filePath}" resolves outside the workspace (${root}). ` +
      'MCP file tools can only read files within the current project.',
    );
  }

  return resolved;
}
