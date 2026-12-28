import { existsSync, statSync } from 'fs';
import { homedir } from 'os';
import path from 'path';
import { expandHomeDirectory, MCP_FILE_READER, shellReads } from '../read-command.js';

export { expandHomeDirectory };
const MAX_FILE_PATHS = 10;

function isExistingFile(candidate: string, cwd: string): boolean {
  const absolutePath = path.isAbsolute(candidate) ? candidate : path.resolve(cwd, candidate);
  try {
    if (!existsSync(absolutePath)) return false;
    return statSync(absolutePath).isFile();
  } catch {
    // [ANTI-PATTERN IGNORED]: this probes arbitrary tokens parsed from shell commands against the
    // filesystem, so stat failures (delete race after existsSync, EACCES, junk tokens) are expected
    // per-token noise; recovery is treating the candidate as not a file, same as existsSync failing.
    return false;
  }
}

function dedupeAndCap(paths: string[]): string[] {
  const seen = new Set<string>();
  const deduped: string[] = [];

  for (const filePath of paths) {
    if (seen.has(filePath)) continue;
    seen.add(filePath);
    deduped.push(filePath);
    if (deduped.length >= MAX_FILE_PATHS) break;
  }

  return deduped;
}

function extractFromBash(toolInput: unknown, cwd: string, homeDirectory: string): string[] {
  const reads = shellReads((toolInput as { command?: unknown })?.command, homeDirectory);
  return dedupeAndCap(reads.flatMap(read => read.files).filter(file => isExistingFile(file, cwd)));
}

function extractFromMcp(toolName: string, toolInput: unknown, cwd: string, homeDirectory: string): string[] {
  if (!MCP_FILE_READER.test(toolName)) return [];

  const input = (toolInput ?? {}) as { path?: unknown; paths?: unknown };
  const candidates: string[] = [];

  if (typeof input.path === 'string') candidates.push(input.path);
  if (Array.isArray(input.paths)) {
    for (const item of input.paths) {
      if (typeof item === 'string') candidates.push(item);
    }
  }

  return dedupeAndCap(candidates.map(candidate => expandHomeDirectory(candidate, homeDirectory)).filter(candidate => isExistingFile(candidate, cwd)));
}

export function extractFilePaths(toolName: string, toolInput: unknown, cwd: string, homeDirectory: string = homedir()): string[] {
  if (toolName === 'Bash') return extractFromBash(toolInput, cwd, homeDirectory);
  if (toolName.startsWith('mcp__')) return extractFromMcp(toolName, toolInput, cwd, homeDirectory);
  return [];
}
