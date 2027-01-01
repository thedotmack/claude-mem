
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync, unlinkSync } from 'fs';
import { randomUUID } from 'crypto';
import { join } from 'path';
import { logger } from './logger.js';
import { toBmpSafe } from './bmp-safe.js';
import { parseJsonWithBom, writeJsonFileAtomic } from '../shared/atomic-json.js';

export interface CursorProjectRegistry {
  [projectName: string]: {
    workspacePath: string;
    installedAt: string;
  };
}

/** The rule file's body until the first refresh writes the timeline. */
export const CURSOR_CONTEXT_PENDING = '*No context yet. Complete your first session and context will appear here.*';

export function cursorContextFile(workspacePath: string): string {
  return join(workspacePath, '.cursor', 'rules', 'claude-mem-context.mdc');
}

export interface CursorMcpConfig {
  mcpServers: {
    [name: string]: {
      command: string;
      args?: string[];
      env?: Record<string, string>;
    };
  };
}

// Valid JSON is not necessarily a config object: an array parses fine, then
// swallows every key assigned to it when the file is written back, so the
// install reports success with nothing registered. A string or number in
// place of the object fails later, inside the merge, with a bare TypeError.
function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function readCursorRegistry(registryFile: string): CursorProjectRegistry {
  try {
    if (!existsSync(registryFile)) return {};
    const parsed = parseJsonWithBom<unknown>(readFileSync(registryFile, 'utf-8'));
    if (!isJsonRecord(parsed)) {
      throw new Error('registry is not a JSON object');
    }
    return parsed as CursorProjectRegistry;
  } catch (error) {
    logger.error('CONFIG', 'Failed to read Cursor registry, using empty registry', {
      file: registryFile,
      error: error instanceof Error ? error.message : String(error)
    });
    return {};
  }
}

export function writeCursorRegistry(registryFile: string, registry: CursorProjectRegistry): void {
  const dir = join(registryFile, '..');
  mkdirSync(dir, { recursive: true });
  // Temp file + rename, like the rest of the installers: a truncated registry
  // would lose the list of folders whose context this install keeps updated.
  writeJsonFileAtomic(registryFile, registry);
}

export function registerCursorProject(
  registryFile: string,
  projectName: string,
  workspacePath: string
): void {
  const registry = readCursorRegistry(registryFile);
  registry[projectName] = {
    workspacePath,
    installedAt: new Date().toISOString()
  };
  writeCursorRegistry(registryFile, registry);
}

export function unregisterCursorProject(registryFile: string, projectName: string): void {
  const registry = readCursorRegistry(registryFile);
  if (registry[projectName]) {
    delete registry[projectName];
    writeCursorRegistry(registryFile, registry);
  }
}

export function writeContextFile(workspacePath: string, context: string): void {
  const rulesDir = join(workspacePath, '.cursor', 'rules');
  const rulesFile = join(rulesDir, 'claude-mem-context.mdc');
  // Random name + exclusive create, as in claude-md-utils: a checkout can ship
  // a predictable `.tmp` sibling, even as a symlink, and it must not be written.
  const tempFile = `${rulesFile}.${randomUUID()}.tmp`;

  mkdirSync(rulesDir, { recursive: true });

  const content = `---
alwaysApply: true
description: "Claude-mem context from past sessions (auto-updated)"
---

# Memory Context from Past Sessions

The following context is from claude-mem, a persistent memory system that tracks your coding sessions.

${toBmpSafe(context)}

---
*Updated after last session. Use claude-mem's MCP search tools for more detailed queries.*
`;

  writeFileSync(tempFile, content, { flag: 'wx' });
  try {
    renameSync(tempFile, rulesFile);
  } catch (error) {
    try { unlinkSync(tempFile); } catch { /* best effort */ }
    throw error;
  }
}

export function configureCursorMcp(mcpJsonPath: string, mcpServerScriptPath: string): void {
  const dir = join(mcpJsonPath, '..');
  mkdirSync(dir, { recursive: true });

  let config: CursorMcpConfig = { mcpServers: {} };
  if (existsSync(mcpJsonPath)) {
    try {
      const parsed = parseJsonWithBom<unknown>(readFileSync(mcpJsonPath, 'utf-8'));
      if (!isJsonRecord(parsed)) {
        throw new Error('mcp.json is not a JSON object');
      }
      if (parsed.mcpServers != null && !isJsonRecord(parsed.mcpServers)) {
        throw new Error('"mcpServers" is not a JSON object');
      }
      config = parsed as unknown as CursorMcpConfig;
      if (!config.mcpServers) {
        config.mcpServers = {};
      }
    } catch (error) {
      // Rewriting it would drop every other MCP server the user configured.
      throw new Error(`Corrupt JSON in ${mcpJsonPath}, refusing to overwrite (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  config.mcpServers['claude-mem'] = {
    command: 'node',
    args: [mcpServerScriptPath]
  };

  // Replace the file instead of truncating it in place: mcp.json holds every
  // MCP server the user configured, and the parse guard above exists so that a
  // bad write cannot cost them. An interrupted in-place write would do exactly
  // that, and uninstallCursorHooks already writes the same file atomically.
  writeJsonFileAtomic(mcpJsonPath, config);
}
