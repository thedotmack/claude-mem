import { sessionMarkerFiles } from '../../shared/session-marker-files.js';
import type { NormalizedHookInput } from '../types.js';

// A new turn is not evidence of a new user request: messages between agents
// start turns too. Remember only a UserPromptSubmit we actually tried and
// couldn't confirm. One native receipt per thread, no text or replay work.
const failed = sessionMarkerFiles('codex-unconfirmed-submit', 'Codex submit');

function thread(input: NormalizedHookInput): string | undefined {
  if (input.platform !== 'codex' || !input.turnId || !/^[\w-]{1,128}$/.test(input.turnId)) return;
  return JSON.stringify([input.sessionId, input.agentId ?? '']);
}

export function noteCodexSubmit(input: NormalizedHookInput, nativePromptId: string | undefined, confirmed: boolean): void {
  if (!nativePromptId || input.hookEventName !== 'UserPromptSubmit') return;
  const key = thread(input);
  if (!key) return;
  if (!confirmed) failed.mark(key, nativePromptId);
  else if (failed.has(key)) failed.clear(key);
}

export function unconfirmedCodexSubmit(input: NormalizedHookInput): { unconfirmedCodexPromptId?: string } {
  const key = thread(input);
  if (!key || !failed.has(key)) return {};
  const id = failed.read(key);
  return id?.startsWith('codex-turn:' + input.turnId + ':') && /^codex-turn:[\w-]{1,128}:[a-f0-9]{64}$/.test(id)
    ? { unconfirmedCodexPromptId: id } : {};
}
