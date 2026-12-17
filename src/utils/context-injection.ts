import path from 'path';
import { existsSync, readFileSync, mkdirSync } from 'fs';
import { toBmpSafe } from './bmp-safe.js';
import { writeTextFileAtomic } from '../shared/atomic-json.js';
import { findTextBlock } from '../services/wire-gateway/library/text-block.js';

export const CONTEXT_TAG_OPEN = '<claude-mem-context>';
export const CONTEXT_TAG_CLOSE = '</claude-mem-context>';

/**
 * Where the managed context block sits in `content`, from its opening tag
 * through its closing tag, or null when there is no complete block. One
 * finder for every marker block (wire-gateway/library/text-block.ts): each
 * tag sits on its own line, inline examples and fenced code belong to the
 * user, and a real closing tag pairs with its nearest real opening tag, so a
 * stray close or dangling open can't swallow the user's text. Writing the
 * block into an agent's instruction file is the Library's (contextBlockItem).
 */
export function findContextBlockRange(content: string): { start: number; end: number } | null {
  return findTextBlock(content, CONTEXT_TAG_OPEN, CONTEXT_TAG_CLOSE);
}

/**
 * Writes the managed context block straight into a Markdown file, for callers
 * that keep their own file outside the Library (such as Aider's memory file).
 * Locates the block with the same finder as findContextBlockRange, and writes atomically
 * so a failed write never truncates the user's authored instructions.
 */
export function injectContextIntoMarkdownFile(
  filePath: string,
  contextContent: string,
  headerLine?: string,
): void {
  const parentDirectory = path.dirname(filePath);
  mkdirSync(parentDirectory, { recursive: true });

  // #2787: strip astral (surrogate-pair) code points so a Claude Code context
  // truncation can't split a pair into a lone surrogate and brick the session.
  const wrappedContent = `${CONTEXT_TAG_OPEN}\n${toBmpSafe(contextContent)}\n${CONTEXT_TAG_CLOSE}`;

  if (existsSync(filePath)) {
    let existingContent = readFileSync(filePath, 'utf-8');

    const block = findContextBlockRange(existingContent);

    if (block) {
      existingContent =
        existingContent.slice(0, block.start) +
        wrappedContent +
        existingContent.slice(block.end);
    } else {
      existingContent = existingContent.trimEnd() + '\n\n' + wrappedContent + '\n';
    }

    writeTextFileAtomic(filePath, existingContent);
  } else {
    if (headerLine) {
      writeTextFileAtomic(filePath, `${headerLine}\n\n${wrappedContent}\n`);
    } else {
      writeTextFileAtomic(filePath, wrappedContent + '\n');
    }
  }
}
