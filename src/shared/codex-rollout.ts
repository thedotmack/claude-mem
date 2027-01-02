export const CODEX_INJECTED_PREFIXES = ['# AGENTS.md', '<environment_context', '<user_instructions', '<permissions', '<INSTRUCTIONS', '<turn_aborted', '<recommended_plugins', '<external_codex_apps_open_page'];

/** A message Codex sends as the user that holds no typed words: a scheduled automation's wake-up, a goal's
 * "continue", a task from another thread. Only when it is the whole message. */
const CODEX_AUTOMATED_MESSAGE = /^<(heartbeat|codex_internal_context|codex_delegation)[\s>][\s\S]*<\/\1>$/;

/** Whether the importers of past chats leave a user text out. Live turns are different: an automation's
 * wake-up starts a turn there, so codexRolloutItems only skips the prefixes. */
export function isCodexInjected(text: string): boolean {
  const trimmed = text.trim();
  return CODEX_INJECTED_PREFIXES.some(prefix => trimmed.startsWith(prefix)) || CODEX_AUTOMATED_MESSAGE.test(trimmed);
}

/** Codex Desktop copies another agent's conversation into a rollout as turns with this id prefix, every record
 * stamped with the import time. Those messages were typed in the other agent, earlier, and its own reader
 * reports them; the turns after the import are the owner's Codex prompts. */
export const CODEX_IMPORTED_TURN_PREFIX = 'external-import-turn-';

/** Native rollout boundaries shared by Stop's answer and file readers. A fork
 * starts with a copy of the parent's history. Only the child's settings event
 * ends that copy. Yield boundaries even for skipped turns to invalidate any
 * answer or file evidence accumulated so far. `sameTurn` marks the boundary of
 * a message sent while Codex works: the exchange is new, the turn goes on. */
export function* codexRolloutItems(lines: string[]) {
  let forkThread: string | undefined;
  let turnId: string | undefined;
  /** The last turn task_started opened. */
  let started: string | undefined;
  let completed = false;
  let aborted = false;
  let lastPrompt: string | undefined;
  let answered = false;
  let superseded = false;
  // Scoped to this bounded scan. A terminal record may identify an anonymous
  // turn, but it cannot bring back an id retired by a newer prompt or abort.
  const retired = new Set<string>();
  function reset(id?: string) {
    if (turnId || lastPrompt !== undefined || answered || completed || aborted) superseded = true;
    if (turnId && turnId !== id) retired.add(turnId);
    turnId = id;
    completed = aborted = answered = false;
    lastPrompt = undefined;
  }
  for (const line of lines) {
    let record;
    try { record = JSON.parse(line); } catch { continue; }
    const item = record?.payload;
    if (!item || typeof item !== 'object') continue;
    const event = record.type === 'event_msg' ? item.type : undefined;
    if (forkThread) {
      // A copied parent can have its own fork header and settings.
      if (event === 'thread_settings_applied' && item.thread_id === forkThread) forkThread = undefined;
      continue;
    }
    if (record.type === 'session_meta') {
      if (item.forked_from_id && typeof item.id === 'string') forkThread = item.id;
      reset();
      yield { boundary: true } as const;
      continue;
    }
    const id = typeof item.turn_id === 'string' && item.turn_id.trim() ? item.turn_id : undefined;
    const terminal = event === 'task_complete' || event === 'turn_aborted';
    if (id && retired.has(id)) continue;
    if (id?.startsWith(CODEX_IMPORTED_TURN_PREFIX) || event === 'task_started') {
      reset(id);
      if (event === 'task_started') started = id;
      yield { boundary: true } as const;
    } else if (terminal) {
      if (aborted || (turnId && id && turnId !== id)) continue;
      // An initial legacy turn may first identify itself at completion. Once
      // another turn has intervened, both sides must already name the same
      // turn. An anonymous duplicate cannot supersede a final answer either.
      if (event === 'task_complete' && ((superseded && (!id || !turnId)) || (!id && (completed || answered)))) continue;
      turnId ??= id;
      if (event === 'turn_aborted') {
        reset();
        aborted = true;
        yield { boundary: true, aborted: true } as const;
        continue;
      }
      completed = true;
    } else if (id && id !== turnId) {
      // turn_context often supplies the first id *after* the user message.
      if (turnId || completed || aborted) {
        reset(id);
        yield { boundary: true } as const;
      } else {
        turnId = id;
      }
    }
    if (turnId?.startsWith(CODEX_IMPORTED_TURN_PREFIX)) continue;
    const message = record.type === 'response_item' && item.type === 'message' && Array.isArray(item.content);
    let prompt: string | undefined;
    if (message && item.role === 'user') {
      const inputs = item.content.flatMap((part: { type?: string; text?: string } | null) =>
        part?.type === 'input_text' && typeof part.text === 'string' && !CODEX_INJECTED_PREFIXES.some(prefix => part.text!.trimStart().startsWith(prefix))
          ? [part.text] : []);
      const text = inputs.join('\n').trim();
      if (text || item.content.some((part: { type?: string } | null) => part?.type === 'input_image')) prompt = text;
    }
    // Codex adds a message sent while it works to the running turn. No task_started follows.
    // A rollout without task events ends a turn with its answer, so the next message starts a new one there.
    const running = !completed && turnId && (turnId === started || !answered) ? turnId : undefined;
    if (event === 'user_message') {
      const text = typeof item.message === 'string' ? item.message.trim() : '';
      if (CODEX_INJECTED_PREFIXES.some(prefix => text.startsWith(prefix))) continue;
      // An empty echo can invalidate a prior answer, but cannot establish
      // prompt privacy. A partial scan may have missed a large user record.
      if (!text) {
        if (answered || completed) {
          reset(id ?? running);
          yield { boundary: true, sameTurn: running !== undefined } as const;
        }
        continue;
      }
      prompt = text;
    }
    if (prompt !== undefined) {
      if (!completed && !answered && prompt === lastPrompt) continue;
      if (completed || aborted || answered || lastPrompt !== undefined) {
        reset(id ?? running);
        yield { boundary: true, sameTurn: running !== undefined } as const;
      }
      lastPrompt = prompt;
    }
    if (aborted) continue;
    let answer: string | undefined;
    if (event === 'task_complete' && typeof item.last_agent_message === 'string') {
      answer = item.last_agent_message;
    } else if (message && item.role === 'assistant' && (item.phase == null || item.phase === 'final_answer')) {
      answer = item.content.flatMap((part: { type?: string; text?: string } | null) =>
        part?.type === 'output_text' && typeof part.text === 'string' ? [part.text] : []).join('\n');
    }
    if (answer?.trim()) answered = true;
    yield { boundary: false, record, item, event, turnId, prompt, answer } as const;
  }
}
