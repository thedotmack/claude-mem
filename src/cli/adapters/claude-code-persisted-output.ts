import { readFileSync, realpathSync, statSync } from 'fs';
import { homedir } from 'os';
import path from 'path';
import { OBS_PROMPT_FIELD_MAX_CHARS, OBS_PROMPT_FIELD_TAIL_RATIO } from '../../sdk/prompts.js';
import { retainTextHeadTail } from '../../shared/text-truncation.js';
import { logger } from '../../utils/logger.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';

/**
 * Claude Code cuts a Bash result longer than `bashOutputMaxChars` (30,000 by default), writes the whole output to
 * `<config>/projects/<project>/<session>/tool-results/<id>.txt`, and sends that path as `persistedOutputPath` (#6282).
 * The `stdout` in the hook payload is then only the head of the output, so the last lines, where a test summary or
 * the final error usually is, never reached the observer. This replaces the end of `stdout` with the end of that file
 * and marks the cut with the real size. `stdout` grows only by the two markers, so the stored row and the observer
 * prompt keep their current bounds. The tail is the share of the field the observer prompt keeps from the end.
 *
 * The worker removes private blocks and secrets only after this cut, which can part a block from its closing tag or
 * a key from its BEGIN line. So they are removed from the whole saved output first, and when there were any, the
 * head, the tail and the sizes all come from what is left.
 *
 * The observer prompt keeps the head and the tail of the whole serialized response and drops its middle, which is
 * where the cut point lands. So the note saying Claude Code cut the output, and by how much, opens `stdout`: the
 * prompt always keeps the head of the field. A short marker still sits at the cut point itself.
 */
const TAIL_CHARS = Math.floor(OBS_PROMPT_FIELD_MAX_CHARS * OBS_PROMPT_FIELD_TAIL_RATIO);

/** Only a file Claude Code wrote under its own `projects/.../tool-results/` directory is read. */
function isClaudeToolResult(file: string): boolean {
  const projects = realpathSync(path.join(process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude'), 'projects'));
  const relative = path.relative(projects, file);
  if (relative === '' || path.isAbsolute(relative) || relative.split(path.sep)[0] === '..') return false;
  return path.basename(path.dirname(file)) === 'tool-results';
}

/**
 * The whole Bash output Claude Code saved, or null when there is no saved file
 * or it is not whole. Claude Code stops saving at 64 MB and reports the size
 * the output really had, so a file of another size cannot give the result back.
 */
export function readWholePersistedOutput(toolResponse: unknown): { path: string; text: string } | null {
  if (!toolResponse || typeof toolResponse !== 'object') return null;
  const { persistedOutputPath, persistedOutputSize } = toolResponse as Record<string, unknown>;
  if (typeof persistedOutputPath !== 'string' || persistedOutputPath === '') return null;
  try {
    const file = realpathSync(persistedOutputPath);
    if (!isClaudeToolResult(file)) return null;
    const stat = statSync(file);
    if (!stat.isFile() || stat.size !== persistedOutputSize) return null;
    return { path: file, text: readFileSync(file, 'utf8') };
  } catch (error: unknown) {
    logger.debug('HOOK', 'Saved tool output unreadable; leaving the result as Claude Code shows it', {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export function withPersistedOutputTail(toolResponse: unknown): unknown {
  if (!toolResponse || typeof toolResponse !== 'object' || Array.isArray(toolResponse)) return toolResponse;
  const response = toolResponse as Record<string, unknown>;
  const { stdout, persistedOutputPath } = response;
  if (typeof stdout !== 'string' || typeof persistedOutputPath !== 'string' || persistedOutputPath === '') return toolResponse;
  try {
    const file = realpathSync(persistedOutputPath);
    if (!isClaudeToolResult(file)) return toolResponse;
    const stat = statSync(file);
    if (!stat.isFile() || stat.size <= Buffer.byteLength(stdout)) return toolResponse;
    const bytes = readFileSync(file);
    const text = bytes.toString('utf8');
    const cleaned = stripMemoryTags(text);
    const removed = cleaned !== text.trim();
    // What is left can fit where Claude Code's stdout did, and then nothing has to be cut.
    if (removed && cleaned.length <= stdout.length) return { ...response, stdout: cleaned };
    // With nothing removed, Claude Code's own head and the file's own bytes are kept as they are.
    const kept = removed ? Buffer.from(cleaned) : bytes;
    const size = kept.length;
    const headChars = stdout.length - Math.min(TAIL_CHARS, Math.floor(stdout.length / 2));
    const { head } = retainTextHeadTail(removed ? cleaned : stdout, headChars, 0);
    const headBytes = Buffer.byteLength(head);
    const tailStart = Math.max(headBytes, size - (stdout.length - head.length));
    const buffer = kept.subarray(tailStart);
    // Start the tail on a whole UTF-8 character.
    let skip = 0;
    while (skip < buffer.length && (buffer[skip] & 0xc0) === 0x80) skip++;
    const tail = buffer.toString('utf8', skip);
    const elidedBytes = tailStart + skip - headBytes;
    return {
      ...response,
      stdout: `<harness-cut original_size_bytes="${size}" elided_bytes="${elidedBytes}" kept="head and end" />\n`
        + `${head}\n... <elided bytes="${elidedBytes}" reason="harness-cut" /> ...\n${tail}`,
    };
  } catch (error: unknown) {
    logger.debug('HOOK', 'Persisted tool output unreadable; keeping the cut stdout', {
      error: error instanceof Error ? error.message : String(error),
    });
    return toolResponse;
  }
}
