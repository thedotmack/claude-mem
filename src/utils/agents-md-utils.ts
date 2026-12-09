import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'fs';
import { dirname, resolve } from 'path';
import { replaceTaggedContent } from './claude-md-utils.js';
import { toBmpSafe } from './bmp-safe.js';
import { ensureDirectoryExists, resolveSymlinkWriteTarget } from '../shared/atomic-json.js';
import { logger } from './logger.js';

export function writeAgentsMd(agentsPath: string, context: string): void {
  if (!agentsPath) return;

  const resolvedPath = resolve(agentsPath);
  if (resolvedPath.includes('/.git/') || resolvedPath.includes('\\.git\\') || resolvedPath.endsWith('/.git') || resolvedPath.endsWith('\\.git')) return;

  const dir = dirname(agentsPath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }

  let existingContent = '';
  if (existsSync(agentsPath)) {
    existingContent = readFileSync(agentsPath, 'utf-8');
  }

  // AGENTS.md is auto-loaded, and its input carries astral emoji by design (the
  // observation type markers in modes/*.json). #2787: a host that truncates the
  // auto-loaded block at a UTF-16 boundary splits a pair, and the provider then
  // refuses every request in the project. Every other context writer sanitizes.
  const contentBlock = `# Memory Context\n\n${toBmpSafe(context)}`;
  const finalContent = replaceTaggedContent(existingContent, contentBlock);

  try {
    const writeTarget = resolveSymlinkWriteTarget(agentsPath);
    ensureDirectoryExists(dirname(writeTarget));
    const tempFile = `${writeTarget}.tmp`;
    writeFileSync(tempFile, finalContent);
    renameSync(tempFile, writeTarget);
  } catch (error: unknown) {
    logger.error('AGENTS_MD', 'Failed to write AGENTS.md', { agentsPath }, error instanceof Error ? error : new Error(String(error)));
  }
}
