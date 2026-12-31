/**
 * Access requests between an observed chat and the agents of whoever can answer.
 *
 * Out: a new `access_request` note from the iMessage observer goes to TeamBrain,
 * which picks the person (cmem.ai's src/lib/teambrain/access-requests.ts). Only
 * the note's five facts and the chat's name are sent, never the messages.
 *
 * In: the requests this install's own person can answer are added to a prompt.
 * A session in the project a request names sees it once, any other session only
 * when no session has. The team brief lists what is open at session start too, so
 * a new session can read one twice: a brief can fail or be hours old by the first
 * prompt, and somebody is waiting.
 *
 * One bounded attempt per call, in the background. A failed one is logged and
 * never repeated from storage: the note itself is saved either way.
 */
import type { ParsedObservation } from '../../sdk/parser.js';
import { ACCESS_REQUESTS_PROMPT_MAX_CHARS, formatAccessRequests, readAccessAsk, type AccessRequest } from '../../shared/access-requests.js';
import { isTeamProject } from '../../shared/team-apps.js';
import { fetchAccessRequests, raiseAccessRequest, teamBrainConnection, type TeamBrainConnection, type TeamBrainSettings } from '../../shared/teambrain.js';
import { logger } from '../../utils/logger.js';
import type { PendingMessageWithId } from '../worker-types.js';

const CHAT_PLATFORM = 'imessage';
const TIMEOUT_MS = 10_000;
/** A prompt this long after the last check starts another, for the next prompt to read. */
const REFRESH_AFTER_MS = 60_000;
const MAX_SESSIONS = 500;
const MAX_ANSWERED = 200;

type Settings = Partial<TeamBrainSettings>;

let open: { account: string; requests: AccessRequest[]; checkedAt: number } = { account: '', requests: [], checkedAt: 0 };
let refreshing: Promise<void> | null = null;
/** The newest request each session was given, and the newest any was, by TeamBrain's clock. A retried prompt gets the same ones again. */
const seenBySession = new Map<string, { newest: number; promptNumber: number; requests: AccessRequest[] }>();
/** Closed from here: a check that was already under way can still list them. */
const answered = new Set<string>();
let seenByAny = 0;
let raising: Promise<void> = Promise.resolve();

const accountOf = (connection: TeamBrainConnection) => `${connection.teambrainUrl} ${connection.syncUserId}`;

function refresh(connection: TeamBrainConnection): Promise<void> {
  refreshing ??= (async () => {
    const account = accountOf(connection);
    // Counted from the start, and for a failed check too, so it is not repeated on every prompt.
    open = { account, requests: open.account === account ? open.requests : [], checkedAt: Date.now() };
    const result = await fetchAccessRequests(connection, TIMEOUT_MS);
    if (result.ok) open = { ...open, requests: result.value };
    // A server from before access requests answers 404.
    else if (result.status !== 404) logger.debug('HTTP', 'Could not check TeamBrain for access requests', { kind: result.kind, status: result.status });
  })().finally(() => { refreshing = null; });
  return refreshing;
}

/** Send a batch's new access-request notes to TeamBrain, in order, without holding up the observer. */
export function enqueueAccessRequests(
  settings: Settings, platform: string, batch: readonly PendingMessageWithId[], notes: readonly ParsedObservation[],
): void {
  if (platform !== CHAT_PLATFORM) return;
  const connection = teamBrainConnection(settings);
  const window = batch.at(-1);
  const asks = notes.flatMap(note => readAccessAsk(note) ?? []);
  if (!connection || !window || asks.length === 0) return;
  const chat = typeof window.tool_input?.chat === 'string' ? window.tool_input.chat : '';
  raising = raising.then(async () => {
    let forYou = false;
    for (const ask of asks) {
      const result = await raiseAccessRequest(connection, { ...ask, chat, askedAt: window._originalTimestamp }, TIMEOUT_MS);
      if (!result.ok) {
        logger.warn('HTTP', 'An access request from a chat did not reach TeamBrain; its note is saved', { kind: result.kind, status: result.status });
        continue;
      }
      logger.info('HTTP', 'Access request from a chat handed to TeamBrain', { ...result.value, state: ask.state });
      forYou ||= result.value.forYou;
    }
    if (!forYou) return;
    // A check already under way may have read the list before this one was added.
    await refreshing;
    await refresh(connection);
  }).catch(error => {
    logger.warn('HTTP', 'Could not hand an access request to TeamBrain', {}, error instanceof Error ? error : new Error(String(error)));
  });
}

/** The requests to add to this prompt, or ''. Reads memory only; the check runs after it. */
export function takeAccessRequests(
  settings: Settings, session: { contentSessionId: string; project: string; promptNumber: number },
): string {
  const connection = teamBrainConnection(settings);
  if (!connection) return '';
  const mine = open.account === accountOf(connection) ? open.requests : [];
  if (open.account !== accountOf(connection) || Date.now() - open.checkedAt > REFRESH_AFTER_MS) void refresh(connection);

  const id = session.contentSessionId;
  const last = seenBySession.get(id);
  if (last?.promptNumber === session.promptNumber) return worded(last.requests);
  const news = mine.filter(request => !answered.has(request.id) && request.raisedAt > (last?.newest ?? 0)
    && (request.raisedAt > seenByAny || (request.project !== null && isTeamProject([request.project], session.project))));
  if (news.length === 0) return '';
  const newest = Math.max(...news.map(request => request.raisedAt));
  seenByAny = Math.max(seenByAny, newest);
  seenBySession.delete(id);
  seenBySession.set(id, { newest, promptNumber: session.promptNumber, requests: news });
  if (seenBySession.size > MAX_SESSIONS) seenBySession.delete(seenBySession.keys().next().value!);
  return worded(news);
}

/** What a prompt says of these, without the ones answered since. */
function worded(requests: readonly AccessRequest[]): string {
  return formatAccessRequests(requests.filter(request => !answered.has(request.id)), ACCESS_REQUESTS_PROMPT_MAX_CHARS);
}

/** An answered request is not shown again. */
export function forgetAccessRequest(id: string): void {
  answered.add(id);
  if (answered.size > MAX_ANSWERED) answered.delete(answered.values().next().value!);
}

/** For tests: wait for what is in the background, and start from nothing. */
export async function settleAccessRequests(): Promise<void> {
  await raising;
  await refreshing;
}
export function resetAccessRequests(): void {
  open = { account: '', requests: [], checkedAt: 0 };
  seenBySession.clear();
  answered.clear();
  seenByAny = 0;
}
