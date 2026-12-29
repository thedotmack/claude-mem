// Human requests own the top level. Agent work and observations are evidence
// beneath a proven native conversation, never substitutes for a human ask.
import { createHash } from 'node:crypto';
import { canonicalJson } from '../sync/CanonicalContent.js';
import { bucketFileAvailable, copyCoversSource, fileUrl, mergeProducts, productsFromDeliverable, productsFromObservation, productsFromToolUse, servableFile } from './work-product.mjs';
import { NO_PROJECT, projectRoot } from './session-project.mjs';
import { REQUEST_ASK_CHARS, REQUEST_RECORD_LIMIT } from './request-limits.mjs';
import { retainTextHeadTail } from '../../shared/text-truncation.js';

// The card shows at most four thumbnails: the card strip in both existing
// galleries shows four (MAX_CARD_THUMBNAILS in src/ui/viewer/utils/media.ts,
// THUMBNAIL_LIMIT in claude-mem-pro's observation-media/media.ts).
export const REQUEST_MEDIA_PREVIEW_LIMIT = 4;

/** The request's images for its card: how many distinct images its observations
 * link, and the newest few by observation recency. `activity` is newest first.
 * An image several observations link counts once. No images, no summary. */
export function requestMediaSummary(activity) {
  const refs = new Map();
  for (const entry of activity) for (const ref of entry.media?.attachments ?? []) if (!refs.has(ref.id)) refs.set(ref.id, ref);
  if (!refs.size) return null;
  return { count: refs.size, preview: [...refs.values()].slice(0, REQUEST_MEDIA_PREVIEW_LIMIT) };
}

export function requestText(value, max = REQUEST_ASK_CHARS) {
  if (typeof value !== 'string') return null;
  const requestSection = value.match(/^\s*#{1,2}\s+My request\s*:\s*(?:\r?\n)?([\s\S]*)$/im);
  const text = (requestSection?.[1] ?? value)
    .replace(/<(environment_context|instructions|system-reminder|turn_aborted|permissions|collaboration_mode|skills_instructions)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/^\s*#\s*AGENTS\.md instructions[^\n]*(?:\n|$)/gim, ' ')
    .replace(/<\/?pasted_content\b[^>]*>/gi, '')
    .trim();
  if (/^\s*#{1,2}\s+Files mentioned by the user\s*:/i.test(text)) return null;
  if (!text || /^\s*<(?:environment_context|instructions|system-reminder)\b/i.test(text)) return null;
  return text.length > max ? `${retainTextHeadTail(text, max - 1, 0).head.trimEnd()}…` : text;
}

export function isHumanActionRequest(value) {
  const text = requestText(value);
  if (!text) return false;
  const plain = text.replace(/[*_`#]/g, '').replace(/\s+/g, ' ').trim();
  if (/^(?:please\s+)?read\s+(?:the\s+)?[\w./ -]*(?:AGENTS|KICKOFF|CLAUDE)\.md(?:\s+and\s+(?:follow|obey|read|apply)(?:\s+it|\s+the\s+instructions)?\s*)?[.!]?$/i.test(plain)) return false;
  if (/^(?:hi|hello|hey|thanks|thank you|ok(?:ay)?|yes|no|sure|continue|go ahead|keep going|resume|done)[.!\s]*$/i.test(plain)) return false;
  if (/^(?:You are (?:Codex|an AI)|Available skills|Environment context)\b/i.test(plain)) return false;
  if (/^(?:(?:please|just)\s+)?make sure (?:this|that|it|everything) (?:is |will be |keeps? )?(?:working|works|ok|okay|correct)(?:[.!\s]*)$/i.test(plain)) return false;
  if (/^you can (?:def(?:initely)? )?do (?:real )?tests?[,;.!\s]/i.test(plain) && !/\b(?:fix|build|create|implement|change|update|rename|remove|add)\b/i.test(plain)) return false;
  if (/(?:^|\s)GOAL\s*:\s*\S/i.test(plain)) return true;
  if (ENGLISH_ACTION.test(plain)) return true;
  // Any other verb acting on an object: "Delete the branch", "List all tasks".
  const opening = IMPERATIVE_OPENING.exec(plain);
  if (opening && !NOT_A_VERB.test(opening[1])) return true;
  // English needs an action, so "list", "ps" or a pasted fragment never
  // becomes a request. Text in other scripts counts once two letters remain.
  if (/[^\x00-\x7F]/.test(plain)) return /\p{L}.*\p{L}/u.test(plain);
  // Plain ASCII without an English word (Turkish, Spanish without accents...)
  // counts once two real words remain; shell commands like "ls -la" do not.
  return !ENGLISH_WORDS.test(plain) && (plain.match(/\b[a-z]{3,}\b/gi) ?? []).length >= 2;
}

const ENGLISH_ACTION = /\b(?:make|build|create|implement|design|fix|investigate|audit|review|write|rewrite|show|see|find|search|explain|compare|help|convert|add|remove|update|rename|run|test|verify|deploy|analyze|analyse|read|tell|open|generate|ship|merge|commit|push|release|publish|set up|i want|i need|can you|could you|would you|how (?:can|do|does|is)|what (?:is|are|does|did)|why (?:is|are|does|did)|do we|do you|(?:is|are|seems?|looks?) (?:broken|failing|wrong)|doesn'?t work|not working)\b/i;
// An opening word, then a determiner or pronoun naming what it acts on.
const IMPERATIVE_OPENING = /^(?:please\s+)?([a-z]{3,})\s+(?:the|this|that|these|those|all|every|each|my|our|your|its|it|them|any|some|a|an)\b/i;
// Opening words that are not verbs: "on main now", "about the login", "now the...".
const NOT_A_VERB = /^(?:the|and|for|with|from|now|then|just|not|about|after|before|into|onto|over|under|like|also|here|there|when|where|what|which|who|why|how|but|yet|all|any|some|its|our|your|this|that|these|those|they|she|his|her|one|two|three)$/i;
const ENGLISH_WORDS = /\b(?:the|a|an|this|that|it|is|are|to|of|and|for|with|in|on|my|me|you|we|please|just|all|so|now|then|from|be|not)\b/i;

const CLAUSE_BREAK = /(?<=[.!?])(?<!\b(?:e\.g|i\.e|vs|cf|St|Dr|Mrs?|Ms)\.)\s|(?<=[。！？])(?![。！？"'\p{Final_Punctuation}\p{Close_Punctuation}]|$)|;\s/gu;

function firstPlainClause(line) {
  if (line.includes('](')) line = line.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  if (line.includes('**')) line = line.replace(/\*\*([^*]+)\*\*/g, '$1');
  const text = line.replace(/^#{1,6}\s*/, '').replace(/^(?:[-*+]|\d+[.)])\s+/, '').replace(/\s+/g, ' ').trim();
  const end = text.search(CLAUSE_BREAK);
  return end < 0 ? text : text.slice(0, end);
}

// Hide matched code spans from both Markdown cleanup and sentence splitting.
function firstClauseFromLine(line) {
  if (!line.includes('`')) return firstPlainClause(line);
  const runs = [...line.matchAll(/`+/g)], literals = [];
  const keep = text => `\0${literals.push(text) - 1}\0`;
  // Save literal NULs too, so the ask itself cannot look like a slot.
  const prose = text => text.includes('\0') ? text.replace(/\0/g, keep) : text;
  const hasLinks = line.includes('](');
  let masked = '', at = 0;
  for (let i = 0; i < runs.length; i++) {
    const start = runs[i].index, len = runs[i][0].length;
    // A backtick in a link destination cannot open a code span in the following text.
    const target = hasLinks ? line.lastIndexOf('](', start) : -1;
    if (target >= at && line.indexOf(')', target) > start && line.lastIndexOf('[', target) >= 0) continue;
    let close = i + 1;
    while (close < runs.length && runs[close][0].length !== len) close++;
    if (close === runs.length) continue;
    masked += prose(line.slice(at, start)) + keep(line.slice(start + len, runs[close].index).trim());
    at = runs[close].index + len;
    i = close;
  }
  return firstPlainClause(masked + prose(line.slice(at)))
    .replace(/\0(\d+)\0/g, (_, index) => literals[index]).replace(/\s+/g, ' ').trim();
}

export function humanRequestTitle(original) {
  const text = requestText(typeof original === 'string' ? original : original?.text);
  if (!text) return '';
  const goal = text.match(/(?:^|\n)\s*GOAL\s*:\s*([^\n]+)/i);
  const wordLines = (value) => value.split(/\n+/).map((line) => line.trim()).filter((line) => line && !/^`{3,}[^`]*$/.test(line));
  // Prefer the words around a pasted code block to the code itself.
  const outsideCode = wordLines(text.replace(/^[ \t]*(`{3,})[^`\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$/gm, ''));
  const lines = outsideCode.length ? outsideCode : wordLines(text);
  const first = goal?.[1] ?? lines[0] ?? '';
  const nextQuotedLine = /\bcalled\s*$/i.test(first) && /^["“'‘]/.test(lines[1] ?? '') ? ` ${lines[1]}` : '';
  const clause = firstClauseFromLine(`${first}${nextQuotedLine}`);
  if (clause.length <= 100) return clause;
  const cut = retainTextHeadTail(clause, 99, 0).head, boundary = cut.lastIndexOf(' ');
  return `${cut.slice(0, boundary > 60 ? boundary : 99).trimEnd()}…`;
}

export const isConversationKey = (value) => { try { const parsed = JSON.parse(value); return Array.isArray(parsed) && parsed[0] === 'conversation' && parsed.length === 3; } catch { return false; } };

export const FOCUS_ASK_CHARS = 400;

/** The title a request starts with when code, not a model, starts it (the judge, or the owner declining a suggestion):
 * the first sentence of its opening ask as the refresh reads that ask (the FOCUS_ASK_CHARS that grouping-input shows,
 * which is also what the judge titles from), copied. Section 3 of the request-progress skill replaces it with a
 * written one. */
export function placeholderTitleFromAsk(askText) {
  const ask = requestText(askText ?? null, FOCUS_ASK_CHARS);
  return humanRequestTitle(ask) || requestText(ask, 120) || 'Untitled request';
}

/** A title or an ask as two are compared: link targets and markdown marks dropped, lower case, spaces collapsed (line
 * breaks too), closing punctuation trimmed. */
function comparableWords(text) {
  return String(text ?? '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`#]/g, '')
    .toLowerCase().replace(/\s+/g, ' ').trim().replace(/[\s.!?…:;,]+$/u, '');
}

/** Whether a title copies its request's opening ask: the placeholder code cuts from the ask, or words the ask starts
 * with (a first sentence a grouping answer copied as typed, a trimmed copy). The one rule for both a title still owed
 * (hasPlaceholderTitle) and a written title refused (writtenTitle), so no title it accepts is owed again next run. */
export function copiesOpeningAsk(title, askText) {
  const words = comparableWords(title);
  if (words === comparableWords(placeholderTitleFromAsk(askText))) return true;
  return words.length > 0 && comparableWords(requestText(askText ?? null, FOCUS_ASK_CHARS)).startsWith(words);
}

export function conversationKey(session) {
  if (!session?.content_session_id || !session?.platform_source) return null;
  return JSON.stringify(['conversation', session.platform_source, session.content_session_id]);
}

function compareSourceOrder(a = null, b = null) {
  if (!a || !b) return 0;
  const time = a[0] - b[0];
  const device = a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0;
  const left = BigInt(a[2]), right = BigInt(b[2]);
  return time || device || (left < right ? -1 : left > right ? 1 : 0);
}

export function originalFor(session, prompts) {
  const ordered = prompts.filter((prompt) => prompt.session_db_id === session.id)
    .sort((a, b) => (a.prompt_number ?? Infinity) - (b.prompt_number ?? Infinity) || (a.created_at_epoch ?? 0) - (b.created_at_epoch ?? 0) || a.id - b.id);
  const first = ordered.find((prompt) => isHumanActionRequest(prompt.prompt_text));
  const initial = () => ({ text: requestText(session.user_prompt), source: 'session-initial-request', sourceId: session.sharedOnly ? null : session.id, url: session.sharedOnly ? null : `/api/work-view/evidence/session/${session.id}`, ...(session.sharedOnly ? { sourceIdentity: { kind: 'session', conversation: conversationKey(session) } } : {}), promptNumber: 1, atEpoch: session.started_at_epoch ?? null });
  if (isHumanActionRequest(session.user_prompt) && (!first || first.prompt_number > 1)) return initial();
  if (first) return { text: requestText(first.prompt_text), source: 'user-prompt', sourceId: first.id, url: `/api/work-view/evidence/prompt/${first.id}`, promptNumber: first.prompt_number, atEpoch: first.created_at_epoch ?? null };
  if (isHumanActionRequest(session.user_prompt)) return initial();
  return null;
}

// `ledger` holds evidence-backed overall-request groups (request-groups.mjs).
// A human request is the top level: one card per ledger group and per
// ungrouped conversation with a substantive human ask, built from its prompts.
// Recorded work, activity, work product and progress attach beneath it when
// they exist. An explicit work-state request_id still wins because the
// producer recorded it directly. A group with a recorded project root keeps
// every conversation the ledger assigned to it; a group whose root is unknown
// stays inside the one its members show.
export function buildHumanRequests(view, records = {}, { titleCache = {}, ledger = null, onProductFile = null, localFiles = true, getProjectRoot = projectRoot } = {}) {
  const sessions = new Map((records.sessions ?? []).map((session) => [session.id, session]));
  const prompts = records.prompts ?? [];
  const promptsBySession = new Map();
  for (const prompt of prompts) {
    if (!promptsBySession.has(prompt.session_db_id)) promptsBySession.set(prompt.session_db_id, []);
    promptsBySession.get(prompt.session_db_id).push(prompt);
  }
  const flattened = (view.agents ?? []).flatMap((agent) => (agent.work ?? []).map((item) => ({ ...item, agentId: agent.id, agentLabel: agent.label, agentSessionId: agent.sessionId })));
  const subagentIds = new Set((view.agents ?? []).filter((agent) => agent.isSubagent).map((agent) => agent.id));
  const activityPool = new Map();
  const agentsById = new Map();
  const agentsBySession = new Map();
  for (const [order, agent] of (view.agents ?? []).entries()) {
    if (!agentsById.has(agent.id)) agentsById.set(agent.id, agent);
    if (!agentsBySession.has(agent.sessionId)) agentsBySession.set(agent.sessionId, []);
    agentsBySession.get(agent.sessionId).push({ agent, order });
  }
  for (const agent of view.agents ?? []) for (const activity of agent.activity ?? []) activityPool.set(`${agent.id}:${activity.id}`, { ...activity, agentId: agent.id, agentLabel: agent.label });
  for (const activity of view.recentActivity ?? []) {
    const agent = agentsById.get(activity.agentGroupId);
    if (agent) activityPool.set(`${agent.id}:${activity.id}`, { ...activity, agentId: agent.id, agentLabel: agent.label });
  }
  // Index the completed pool so a recent copy still replaces its local copy,
  // and equal-time matches retain the pool's original insertion order.
  const activityByAgent = new Map();
  for (const activity of activityPool.values()) {
    if (!activityByAgent.has(activity.agentId)) activityByAgent.set(activity.agentId, []);
    activityByAgent.get(activity.agentId).push(activity);
  }
  function activityFor(items, requestId, limit) {
    const matches = new Map();
    for (const item of items) {
      const refs = new Set((item.sourceRefs ?? []).map((ref) => `${ref.kind}:${ref.id}`));
      for (const activity of activityByAgent.get(item.agentId) ?? []) {
        const direct = refs.has(activity.id) || (activity.sourceRef && refs.has(`${activity.sourceRef.kind}:${activity.sourceRef.id}`));
        const observationForPrompt = activity.kind === 'observation' && item.request?.key && activity.requestKey === item.request.key;
        if (direct || observationForPrompt) matches.set(`${activity.agentId}:${activity.id}`, { ...activity, promptRequestKey: activity.requestKey ?? null, requestKey: requestId });
      }
    }
    return [...matches.values()].sort((a, b) => (b.atEpoch ?? 0) - (a.atEpoch ?? 0)).slice(0, limit);
  }
  const explicitIds = new Map();
  for (const item of flattened) {
    const key = conversationKey(sessions.get(item.agentSessionId));
    if (key && item.requestId) {
      if (!explicitIds.has(key)) explicitIds.set(key, new Set());
      explicitIds.get(key).add(String(item.requestId));
    }
  }
  const sessionsByKey = new Map();
  for (const session of sessions.values()) {
    const key = conversationKey(session);
    if (key && !sessionsByKey.has(key)) sessionsByKey.set(key, session);
  }
  // A group decided before its project was known (the "no project" root) takes the repository its
  // members show now: the anchor's, else the one repository its other members went to. Members in any
  // other repository are not part of it.
  let projectsByGroup;
  const rootFromMembers = (groupId, group) => {
    const anchorRoot = getProjectRoot(sessionsByKey.get(group.anchor)?.project);
    if (anchorRoot) return anchorRoot;
    // Only loaded sessions can supply a project. Look up their assignments
    // once, lazily, instead of scanning the full ledger for every missing root.
    if (!projectsByGroup) {
      projectsByGroup = new Map();
      for (const [key, session] of sessionsByKey) {
        const id = ledger.groups.conversations[key];
        if (!id) continue;
        if (!projectsByGroup.has(id)) projectsByGroup.set(id, []);
        projectsByGroup.get(id).push(session.project);
      }
    }
    const memberRoots = new Set((projectsByGroup.get(groupId) ?? [])
      .map((project) => getProjectRoot(project)).filter(Boolean));
    return memberRoots.size === 1 ? [...memberRoots][0] : NO_PROJECT;
  };
  // The root of a group whose stored root is unknown: a group decided before roots were recorded takes
  // its anchor's.
  const derivedRoots = new Map();
  const groupRoot = (groupId) => {
    const group = ledger?.groups?.groups?.[groupId];
    if (group?.projectRoot === NO_PROJECT) {
      if (!derivedRoots.has(groupId)) derivedRoots.set(groupId, rootFromMembers(groupId, group));
      return derivedRoots.get(groupId);
    }
    return getProjectRoot(sessionsByKey.get(group?.anchor)?.project);
  };
  // A group with a recorded project root keeps every conversation the ledger assigned to it: `apply`
  // decided that membership against the root, and a decision may name a root its members did not all
  // work from. A group whose root is unknown joins a conversation only from the root the group shows
  // now; in a group decided before its project was known, a member that still shows no project stays too.
  const groupFor = (key, session) => {
    const groupId = key ? ledger?.groups?.conversations?.[key] ?? null : null;
    if (!groupId) return null;
    const storedRoot = ledger.groups.groups[groupId]?.projectRoot;
    if (typeof storedRoot === 'string' && storedRoot !== NO_PROJECT) return groupId;
    const own = getProjectRoot(session?.project), expected = groupRoot(groupId);
    return own == null || expected == null || own === expected || (storedRoot === NO_PROJECT && own === NO_PROJECT) ? groupId : null;
  };
  const requests = new Map(), unlinkedWork = [];
  const requestFor = (id, { key, original, groupId = null, explicit = null, explicitText = null }) => {
    let request = requests.get(id);
    // A group keeps its first ask in the ledger, so the start holds even when
    // the anchor conversation is outside the loaded records.
    const anchorAsk = groupId ? ledger?.groups?.groups?.[groupId]?.anchorAsk ?? null : null;
    if (anchorAsk && (anchorAsk.atEpoch ?? Infinity) < (original.atEpoch ?? Infinity)) original = anchorAsk;
    if (!request) {
      request = { id, conversationKey: key, conversationKeys: [], original, explicitRequestText: explicitText, scopeUpdates: [], projects: [], agentIds: [], items: [], workstreams: [], updatedAtEpoch: 0, explicitRequestId: explicit, groupId };
      requests.set(id, request);
    } else {
      if (!request.explicitRequestText && explicitText) request.explicitRequestText = explicitText;
      // An overall request starts at its earliest linked human ask.
      if (groupId && (original.atEpoch ?? Infinity) < (request.original.atEpoch ?? Infinity)) request.original = original;
    }
    if (key && !request.conversationKeys.includes(key)) request.conversationKeys.push(key);
    return request;
  };
  const addProject = (request, project) => { if (typeof project === 'string' && project && !request.projects.includes(project)) request.projects.push(project); };

  // 1. Requests from prompts: every ungrouped conversation with a substantive
  // human ask, and every group, whether or not any work was recorded yet.
  // Equal-time asks must choose the same original on every replica, whose
  // local session IDs and read order can differ after canonical sync.
  for (const [key, session] of [...sessionsByKey].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    // Its work is filed under the request ids the producer recorded.
    if (explicitIds.has(key) || ledger?.groups?.ignored?.[key]) continue;
    const original = originalFor(session, promptsBySession.get(session.id) ?? []);
    if (!original) continue;
    const groupId = groupFor(key, session);
    addProject(requestFor(groupId ? JSON.stringify(['overall-request', groupId]) : key, { key, original, groupId }), session.project);
  }
  // A group whose conversations are all outside the loaded records shows from its stored first ask.
  for (const [groupId, group] of Object.entries(ledger?.groups?.groups ?? {})) {
    const id = JSON.stringify(['overall-request', groupId]);
    if (requests.has(id) || !group?.anchorAsk || ledger?.groups?.ignored?.[group.anchor]) continue;
    const anchorSession = sessionsByKey.get(group.anchor);
    // The anchor itself is loaded, so its ask (or its recorded request id) already decided the card.
    if (anchorSession) continue;
    requestFor(id, { key: isConversationKey(group.anchor) ? group.anchor : null, original: group.anchorAsk, groupId });
  }

  // 2. Recorded work attaches beneath its request.
  for (const item of flattened) {
    const session = sessions.get(item.agentSessionId);
    const key = conversationKey(session);
    const knownIds = explicitIds.get(key);
    const explicit = item.requestId ? String(item.requestId) : knownIds?.size === 1 ? [...knownIds][0] : null;
    if (!item.requestId && knownIds?.size > 1) {
      unlinkedWork.push({ ...item, reason: 'multiple-explicit-requests-without-item-link' });
      continue;
    }
    let original = session ? originalFor(session, promptsBySession.get(session.id) ?? []) : null;
    const explicitText = isHumanActionRequest(item.requestText) ? requestText(item.requestText) : null;
    if (!original && explicit && explicitText) original = { text: explicitText, source: 'explicit-work-state-request', sourceId: item.id, url: item.url, promptNumber: null, atEpoch: item.lastUpdateEpoch ?? null };
    if (!original || (!key && !explicit)) {
      unlinkedWork.push({ ...item, reason: key ? 'no-substantive-human-request' : 'no-confirmed-conversation-or-explicit-request' });
      continue;
    }
    // The grouping agent ruled this conversation out as a human goal; an
    // explicit request_id recorded by the producer still stands on its own.
    if (!explicit && key && ledger?.groups?.ignored?.[key]) {
      unlinkedWork.push({ ...item, reason: 'ignored-by-request-grouping' });
      continue;
    }
    const groupId = !explicit ? groupFor(key, session) : null;
    // One request id names one request per project root; worktrees of a repo share it.
    const root = getProjectRoot(session?.project) ?? getProjectRoot(item.project);
    const id = explicit ? JSON.stringify(root == null ? ['explicit-request', explicit] : ['explicit-request', root, explicit]) : groupId ? JSON.stringify(['overall-request', groupId]) : key;
    const request = requestFor(id, { key, original, groupId, explicit, explicitText });
    addProject(request, session?.project);
    addProject(request, item.project);
    if (!request.agentIds.includes(item.agentId)) request.agentIds.push(item.agentId);
    request.items.push(item);
    request.updatedAtEpoch = Math.max(request.updatedAtEpoch, item.lastUpdateEpoch ?? 0);
  }

  // Recorded work product joins a request through its conversation. A
  // conversation split across several explicit requests proves none of them.
  const requestsByConversation = new Map();
  for (const request of requests.values()) for (const key of request.conversationKeys) {
    if (!requestsByConversation.has(key)) requestsByConversation.set(key, []);
    requestsByConversation.get(key).push(request);
  }
  const sessionsByMemory = new Map([...sessions.values()].filter((session) => session.memory_session_id).map((session) => [session.memory_session_id, session]));
  const recordedProducts = new Map();
  const attach = (session, products) => {
    const owners = requestsByConversation.get(conversationKey(session));
    if (owners?.length !== 1 || !products.length) return;
    if (!recordedProducts.has(owners[0])) recordedProducts.set(owners[0], []);
    recordedProducts.get(owners[0]).push(...products);
  };
  for (const call of records.productCalls ?? []) attach(sessions.get(call.session_db_id), productsFromToolUse(call));
  for (const observation of records.productObservations ?? []) attach(sessionsByMemory.get(observation.memory_session_id), productsFromObservation(observation));
  // A deliverables row names its conversation itself (platform + content session), so it needs no loaded session row.
  for (const row of records.productDeliverables ?? []) attach(row, productsFromDeliverable(row));
  for (const record of records.sharedProducts ?? []) {
    const session = sessionsByKey.get(record.conversationKey);
    if (session) attach(session, record.products ?? []);
  }

  const sessionIdsByKey = new Map();
  for (const session of sessions.values()) {
    const key = conversationKey(session);
    if (key) sessionIdsByKey.set(key, [...(sessionIdsByKey.get(key) ?? []), session.id]);
  }
  for (const request of requests.values()) {
    const merged = mergeProducts([...(recordedProducts.get(request) ?? []), ...request.items.flatMap((item) => item.workProduct ?? [])]);
    // Reviews cover recorded outputs too, including publications and saved
    // copies that arrive without another work-state update. Hash before disk
    // availability and copy coverage change which links the card displays.
    // Local Git products have no remote URL. Match the JSON representation
    // sent to the viewer, which omits those undefined optional properties.
    // Version the empty set too: a check made before the first product arrives
    // must not look like a pre-upgrade fingerprint eligible for adoption.
    request.sourceProductHash = createHash('sha256').update(canonicalJson(JSON.parse(JSON.stringify(merged)))).digest('hex');
    // Legacy checks did not record this hash. Carry one forward only when all
    // current products have known source times that predate the check.
    let latestProductEpoch = 0, allProductTimesKnown = true;
    for (const product of merged) {
      if (Number.isFinite(product.atEpoch) && product.atEpoch > 0) latestProductEpoch = Math.max(latestProductEpoch, product.atEpoch);
      else allProductTimesKnown = false;
    }
    request.sourceProductRecordedAtEpoch = allProductTimesKnown ? latestProductEpoch : null;
    // A recorded publication or saved copy is new activity even when it
    // arrives without an observation or another work-state update.
    request.updatedAtEpoch = Math.max(request.updatedAtEpoch, latestProductEpoch);
    // A bucket copy that is on disk replaces the record that points at where the file was made (that place is often
    // deleted later), unless the file has been written since the copy: then the record is a newer version and stays.
    const copies = localFiles ? merged.filter((product) => product.deliverable && product.sourcePath) : [];
    const coverage = new Map(copies.map(copy => [copy, copyCoversSource(copy, copy.sourcePath)]));
    const covered = (product) => Boolean(product.path) && copies.some((copy) => copy.sourcePath === product.path && coverage.get(copy));
    request.workProduct = merged.filter((product) => !covered(product))
      .map((product) => {
        const available = product.path ? localFiles && Boolean(servableFile(product)) : product.deliverable ? localFiles && bucketFileAvailable(product) : true;
        if (product.path || product.bucketPath) onProductFile?.(product, available, coverage.get(product) ?? null);
        return { ...product, fileUrl: localFiles ? fileUrl(product) : null, available };
      });
    const relatedIds = new Set(request.conversationKeys.flatMap((key) => sessionIdsByKey.get(key) ?? []));
    const related = [...relatedIds].flatMap((id) => promptsBySession.get(id) ?? []);
    // A new ask is activity on its request, even before any agent records work.
    request.updatedAtEpoch = Math.max(request.updatedAtEpoch, request.original.atEpoch ?? 0, ...related.map((prompt) => prompt.created_at_epoch ?? 0));
    if (!request.agentIds.length) {
      const relatedAgents = [...relatedIds].flatMap((id) => agentsBySession.get(id) ?? [])
        .sort((a, b) => a.order - b.order);
      for (const { agent } of relatedAgents) if (!request.agentIds.includes(agent.id)) request.agentIds.push(agent.id);
    }
    request.scopeUpdates = related.filter((prompt) => !(request.original.source === 'user-prompt' && prompt.id === request.original.sourceId) && requestText(prompt.prompt_text) && (request.original.promptNumber == null || prompt.prompt_number >= request.original.promptNumber))
      .sort((a, b) => {
        const first = conversationKey(sessions.get(a.session_db_id)) ?? '';
        const second = conversationKey(sessions.get(b.session_db_id)) ?? '';
        return (b.created_at_epoch ?? 0) - (a.created_at_epoch ?? 0) || b.prompt_number - a.prompt_number
          || (first < second ? 1 : first > second ? -1 : 0) || b.id - a.id;
      })
      .slice(0, 6).reverse().map((prompt) => ({ text: requestText(prompt.prompt_text, 500), sourceId: prompt.id, url: `/api/work-view/evidence/prompt/${prompt.id}`, promptNumber: prompt.prompt_number, atEpoch: prompt.created_at_epoch ?? null }));
    const streams = new Map();
    for (const item of request.items) {
      const id = item.listId ?? JSON.stringify(['agent-session', item.agentId]);
      if (!streams.has(id)) streams.set(id, { id, title: item.listName ?? item.title, agentIds: [], items: [] });
      const stream = streams.get(id);
      if (!stream.agentIds.includes(item.agentId)) stream.agentIds.push(item.agentId);
      stream.items.push(item);
    }
    request.workstreams = [...streams.values()];
    // The conversation's own agent leads; a subagent it launched only helps.
    request.agentIds.sort((a, b) => Number(subagentIds.has(a)) - Number(subagentIds.has(b)));
    for (const stream of request.workstreams) stream.activity = activityFor(stream.items, request.id, 20);
    // Its newest records only, a bound on its share of the snapshot and its detail (request-limits.mjs, which gives the
    // measurement and how My Work says the cap was reached).
    request.activity = activityFor(request.items, request.id, REQUEST_RECORD_LIMIT);
    // Counted over the same rows the drawer lists, so the card's count is the number of images the drawer can show.
    const media = requestMediaSummary(request.activity);
    if (media) request.media = media;
    const metadata = (key) => request.items.map((item) => ({ item, record: item[key] })).filter(({ record }) => record).sort((a, b) => (b.record.atEpoch ?? 0) - (a.record.atEpoch ?? 0));
    const lifecycleRecords = request.items.flatMap((item) => [
      ...(typeof item.requestStatus === 'string' && item.requestStatus.trim() ? [{ status: item.requestStatus.trim(), explicit: true, field: 'request_status', sourceId: item.id, url: item.url, atEpoch: item.requestStatusSource?.atEpoch ?? item.lastUpdateEpoch ?? null, sourceOrder: item.requestStatusSource?.sourceOrder ?? null, sourceRef: item.requestStatusSource?.sourceRef ?? null }] : []),
      ...(typeof item.requestComplete === 'boolean' ? [{ status: item.requestComplete ? 'done' : 'open', complete: item.requestComplete, explicit: true, field: 'request_complete', sourceId: item.id, url: item.url, atEpoch: item.requestCompleteSource?.atEpoch ?? item.lastUpdateEpoch ?? null, sourceOrder: item.requestCompleteSource?.sourceOrder ?? null, sourceRef: item.requestCompleteSource?.sourceRef ?? null }] : []),
    ]).sort((a, b) => (b.atEpoch ?? 0) - (a.atEpoch ?? 0)
      || compareSourceOrder(b.sourceOrder, a.sourceOrder)
      || Number(b.field === 'request_complete') - Number(a.field === 'request_complete'));
    request.lifecycle = lifecycleRecords[0] ?? null;
    request.startedAtEpoch = request.original.atEpoch ?? null;
    request.progress = request.groupId ? ledger?.progress?.[request.groupId] ?? null : null;
    request.completedAtEpoch = request.lifecycle && (request.lifecycle.complete === true || ['done', 'completed', 'complete', 'shipped', 'delivered'].includes(request.lifecycle.status.toLowerCase())) ? request.lifecycle.atEpoch : null;
    request.requestedBy = metadata('requestedBySource')[0]?.item.requestedBy ?? null;
    request.requestedBySource = metadata('requestedBySource')[0]?.record ?? null;
    request.shipEstimate = metadata('shipEstimateSource')[0]?.item.shipEstimate ?? null;
    request.shipEstimateSource = metadata('shipEstimateSource')[0]?.record ?? null;
    request.stageSourceText = metadata('stageSource')[0]?.item.stageSourceText ?? null;
    request.stageSource = metadata('stageSource')[0]?.record ?? null;
    const collect = (section, valueKey) => {
      const unique = new Map();
      for (const item of request.items) for (const value of item.afterShip?.[section] ?? []) {
        const key = JSON.stringify([value.kind ?? section, value[valueKey]]);
        if (!unique.has(key)) unique.set(key, { ...value, sourceRefs: [] });
        const target = unique.get(key);
        for (const ref of value.sourceRefs ?? []) if (!target.sourceRefs.some((other) => other.kind === ref.kind && other.id === ref.id)) target.sourceRefs.push(ref);
      }
      return [...unique.values()];
    };
    const resources = collect('resources', 'url'), classifications = collect('classifications', 'text'), notes = collect('notes', 'text');
    request.afterShip = resources.length || classifications.length || notes.length ? { resources, classifications, notes } : null;
    const cached = titleCache instanceof Map ? titleCache.get(request.id) : titleCache[request.id];
    const cachedTitle = typeof cached === 'string' ? cached.trim() : cached && cached.source === request.original.source && cached.sourceId != null && String(cached.sourceId) === String(request.original.sourceId) && typeof cached.title === 'string' ? cached.title.trim() : '';
    const groupTitle = request.groupId ? ledger?.groups?.groups?.[request.groupId]?.title?.trim() ?? '' : '';
    request.title = cachedTitle || groupTitle || humanRequestTitle(request.explicitRequestText ?? request.original);
    request.titleSource = cachedTitle ? 'title-cache' : groupTitle ? 'request-group' : request.explicitRequestText ? 'explicit-work-state-request' : 'original-human-request';
    request.items.sort((a, b) => (b.lastUpdateEpoch ?? 0) - (a.lastUpdateEpoch ?? 0));
  }
  return { humanRequests: [...requests.values()].sort((a, b) => b.updatedAtEpoch - a.updatedAtEpoch), unlinkedWork };
}
