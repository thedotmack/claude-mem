import { existsSync } from 'fs';
import { readTranscriptTail } from '../shared/advisor-transcript.js';
import { codexRolloutItems } from '../shared/codex-rollout.js';
import { DELIVERABLE_SCAN_TAIL_BYTES, isPrivatePrompt } from '../shared/deliverables-transcript.js';
import { contentToText, findLastJsonlEntryBackward } from '../shared/transcript-parser.js';
import { stripEditorContext, stripSystemReminderBlocks } from '../utils/tag-stripping.js';
import type { NormalizedHookInput } from './types.js';

/**
 * Whether the event a hook reports belongs to a prompt that was entirely
 * <private>. The worker looks that prompt up in its own table
 * (PrivacyCheckValidator). In server runtime the event leaves from the hook, so
 * the transcript answers instead: Claude Code and Codex name the prompt or turn
 * in the hook input and in the transcript. As in the worker, a prompt that
 * cannot be found does not make the turn private.
 */
export function isPrivateTurn({ platform, transcriptPath, turnId }: NormalizedHookInput): boolean {
  const isPrivate = platform === 'claude-code' ? isPrivateClaudePrompt : platform === 'codex' ? isPrivateCodexTurn : undefined;
  return Boolean(isPrivate && transcriptPath && existsSync(transcriptPath) && isPrivate(transcriptPath, turnId));
}

function isPrivateClaudePrompt(transcriptPath: string, promptId: string | undefined): boolean {
  let anyPrompt = !promptId;
  return findLastJsonlEntryBackward(transcriptPath, row => {
    if (row.type !== 'user' || row.isSidechain || row.isMeta || row.isCompactSummary) return undefined;
    if (row.origin && row.origin.kind !== 'human') {
      // A background task's notice gets a prompt id of its own, but the user's turn goes on.
      anyPrompt ||= row.promptId === promptId;
      return undefined;
    }
    if (!anyPrompt && row.promptId !== promptId) return undefined;
    const content = row.message?.content;
    const prompt = stripSystemReminderBlocks(contentToText(content) ?? '').trim();
    const hasMedia = Array.isArray(content) && content.some(block => block?.type === 'image' || block?.type === 'document');
    return prompt || hasMedia ? isPrivatePrompt(stripEditorContext(prompt)) : undefined;
  }) ?? false;
}

function isPrivateCodexTurn(transcriptPath: string, turnId: string | undefined): boolean {
  for (let bytes = DELIVERABLE_SCAN_TAIL_BYTES; ; bytes *= 4) {
    const { text, startOffset } = readTranscriptTail(transcriptPath, bytes);
    let current: boolean | undefined;
    let isPrivate: boolean | undefined;
    for (const item of codexRolloutItems(text.split('\n'))) {
      if (item.boundary) current = undefined;
      else if (item.prompt !== undefined) current = isPrivatePrompt(item.prompt);
      // The turn's id can come after its prompt.
      if (current !== undefined && (!turnId || item.turnId === turnId)) isPrivate = current;
    }
    if (isPrivate !== undefined || startOffset === 0) return isPrivate ?? false;
  }
}
