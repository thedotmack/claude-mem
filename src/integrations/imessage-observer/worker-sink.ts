/**
 * Hands conversation windows to the Claude-Mem worker through the same
 * endpoints every other host uses:
 *
 *   conversation starts → POST /api/sessions/init       (the request the observer reads)
 *   each window         → POST /api/sessions/observations (one "tool" event: the transcript)
 *   conversation ends   → POST /api/sessions/summarize, then /api/sessions/session-end
 *
 * One bounded attempt per call and no retry, outbox or replay. If the worker
 * is down, that window is skipped and logged: a gap in memory, never a
 * backlog that spends later (docs/architecture/observer-lifecycle.md).
 */
import { createHash } from 'node:crypto';
import { retainTextHeadTail } from '../../shared/text-truncation.js';
import type { ChatInfo } from './types.js';
import type { BatcherAction, Conversation, WindowEntry } from './batcher.js';
import { cleanMessageText, conversationPrompt, formatStamp, formatTranscript, participantLabels, type PeopleBook } from './transcript.js';

export const PLATFORM_SOURCE = 'imessage';
export const TOOL_NAME = 'iMessageGroupChat';

/** POST a JSON body; resolves with the parsed reply or throws. */
export type WorkerPost = (route: string, body: unknown) => Promise<unknown>;

export interface SinkLog {
  info(message: string): void;
  warn(message: string): void;
}

export interface DeliveredWindow {
  chatGuid: string;
  project: string;
  contentSessionId: string;
  entries: number;
}

/** Usage shape of one window. No chat id, name, or transcript. `dropped` is a window that never reached the worker. */
export interface WindowUsage {
  outcome: 'sent' | 'skipped' | 'excluded' | 'error' | 'dropped';
  messageCount: number;
  isGroup: boolean;
}

export function shortHash(value: string, length = 8): string {
  return createHash('sha256').update(value).digest('hex').slice(0, length);
}

export function contentSessionIdFor(chatGuid: string, conversation: Conversation): string {
  return `imessage-${shortHash(chatGuid, 12)}-${conversation.id}`;
}

interface SessionState {
  started: boolean;
  excluded: boolean;
  /** The latest window handed over, for the end-of-conversation summary. Bounded. */
  recap?: string;
}

/** The summary is written from the tail of the last window, never more than this. */
const RECAP_CHARS = 6_000;

export class WorkerSink {
  private readonly sessions = new Map<string, SessionState>();
  readonly delivered: DeliveredWindow[] = [];
  skippedWindows = 0;

  constructor(
    private readonly post: WorkerPost,
    private readonly book: PeopleBook,
    private readonly log: SinkLog,
    /** The request the observer reads for a chat; read when a conversation starts. */
    private readonly promptFor: (chat: ChatInfo) => string = chat => conversationPrompt(chat, book),
    private readonly onWindow?: (usage: WindowUsage) => void,
  ) {}

  /** `enqueuedAt` is when the window was queued for hand-over (epoch ms). */
  async handle(action: BatcherAction, chat: ChatInfo, project: string, enqueuedAt = Date.now(), stillSelected = () => true): Promise<void> {
    const contentSessionId = contentSessionIdFor(action.chatGuid, action.conversation);
    if (action.kind === 'window') {
      await this.sendWindow(contentSessionId, action.entries, chat, project, enqueuedAt, stillSelected);
    } else {
      await this.endConversation(contentSessionId, stillSelected());
    }
  }

  private async start(contentSessionId: string, chat: ChatInfo, project: string, at: Date): Promise<SessionState> {
    const known = this.sessions.get(contentSessionId);
    if (known?.started || known?.excluded) return known;
    const reply = await this.post('/api/sessions/init', {
      contentSessionId,
      project,
      prompt: this.promptFor(chat),
      platformSource: PLATFORM_SOURCE,
      customTitle: `iMessage: ${cleanMessageText(chat.displayName)}`,
      eventOccurredAtEpochMs: at.getTime(),
    }) as { skipped?: boolean; reason?: string } | null;
    const state: SessionState = reply?.skipped === true && reply.reason !== 'duplicate'
      ? { started: false, excluded: true }
      : { started: true, excluded: false };
    if (state.excluded) this.log.info(`Chat "${chat.displayName}" is excluded by Claude-Mem (${reply?.reason ?? 'skipped'}).`);
    this.sessions.set(contentSessionId, state);
    return state;
  }

  private noteWindow(outcome: WindowUsage['outcome'], entries: WindowEntry[], chat: ChatInfo): void {
    const messageCount = entries.filter(entry => entry.kind === 'message').length;
    this.onWindow?.({ outcome, messageCount, isGroup: chat.isGroup });
  }

  private async sendWindow(contentSessionId: string, entries: WindowEntry[], chat: ChatInfo, project: string, enqueuedAt: number, stillSelected: () => boolean): Promise<void> {
    if (entries.length === 0) return;
    const first = entries[0]!.at;
    const last = entries[entries.length - 1]!.at;
    try {
      const session = await this.start(contentSessionId, chat, project, first);
      if (session.excluded) {
        this.noteWindow('excluded', entries, chat);
        return;
      }
      // A user can untick a chat during the worker's asynchronous session init.
      if (!stillSelected()) {
        this.skippedWindows += 1;
        this.noteWindow('skipped', entries, chat);
        await this.endConversation(contentSessionId, false);
        return;
      }
      const transcript = formatTranscript(entries, this.book);
      const reply = await this.post('/api/sessions/observations', {
        contentSessionId,
        platformSource: PLATFORM_SOURCE,
        tool_name: TOOL_NAME,
        tool_input: {
          chat: cleanMessageText(chat.displayName),
          members: participantLabels(chat, this.book),
          from: formatStamp(first),
          to: formatStamp(last),
          messages: entries.filter(entry => entry.kind === 'message').length,
        },
        tool_response: transcript,
        tool_use_id: `imsg-${shortHash(chat.guid, 12)}-${shortHash(entries.map(entry => entry.id).join('|'), 16)}`,
        eventOccurredAtEpochMs: last.getTime(),
        enqueuedAtEpochMs: enqueuedAt,
      }) as { status?: string; reason?: string } | null;
      if (reply?.status === 'skipped') {
        // The worker turned it down (too old, buffer full, excluded). Keep nothing of it.
        this.skippedWindows += 1;
        this.noteWindow('skipped', entries, chat);
        this.log.warn(`The worker skipped ${entries.length} messages from "${chat.displayName}" (${reply.reason ?? 'skipped'}).`);
        return;
      }
      this.noteWindow('sent', entries, chat);
      this.delivered.push({ chatGuid: chat.guid, project, contentSessionId, entries: entries.length });
      this.log.info(`Sent ${entries.length} messages from "${chat.displayName}" to ${project}.`);
      if (!stillSelected()) {
        await this.endConversation(contentSessionId, false);
        return;
      }
      session.recap = `Latest messages in the iMessage ${chat.isGroup ? 'group chat' : 'conversation'} "${cleanMessageText(chat.displayName)}":\n`
        + (transcript.length > RECAP_CHARS ? '...\n' + retainTextHeadTail(transcript, 0, RECAP_CHARS).tail : transcript);
    } catch (error) {
      // No retry: the window is dropped and the gap is logged.
      this.skippedWindows += 1;
      this.noteWindow('error', entries, chat);
      // A failed init is not remembered, so the next window starts the session fresh.
      this.log.warn(`Skipped ${entries.length} messages from "${chat.displayName}": ${describe(error)}`);
    }
  }

  private async endConversation(contentSessionId: string, summarize: boolean): Promise<void> {
    const session = this.sessions.get(contentSessionId);
    this.sessions.delete(contentSessionId);
    if (!session?.started) return;
    try {
      // Summarize only from a window the worker accepted. The summary is a new
      // request made now, when the conversation ends, so it carries now as its time.
      if (summarize && session.recap) {
        try {
          await this.post('/api/sessions/summarize', {
            contentSessionId,
            platformSource: PLATFORM_SOURCE,
            last_assistant_message: session.recap,
            enqueuedAtEpochMs: Date.now(),
          });
        } catch (error) {
          // The summary is skipped, but the worker still needs the end metadata.
          this.log.warn(`Could not summarize conversation ${contentSessionId}: ${describe(error)}`);
        }
      }
      await this.post('/api/sessions/session-end', {
        contentSessionId,
        platformSource: PLATFORM_SOURCE,
        reason: 'conversation_quiet',
      });
    } catch (error) {
      this.log.warn(`Could not close conversation ${contentSessionId}: ${describe(error)}`);
    }
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
