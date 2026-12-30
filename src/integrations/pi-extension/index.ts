/**
 * First-party Pi extension. Builds on the native event and three-layer recall
 * design in husniadil/pi-mem (MIT, copyright 2026 Husni Adil Makmur).
 * The original license is retained in pi/THIRD-PARTY-LICENSE.txt.
 *
 * Unlike the external extension's fire-and-forget subprocesses, a session's
 * capture queue records its prompt before its tools and summary. Identity
 * comes from Pi's session manager: session_start carries a reason, not an ID.
 */
import { nativeSearchDescription } from '../../shared/search-first.js';
import { Type, type TSchema } from 'typebox';
import { canonicalCaptureToolName } from '../../shared/capture-tool-names.js';
import { createHarnessWorkerClient, readHarnessBooleanSetting } from '../harness-worker.js';
import {
  buildQualifiedToolError,
  classifyValidationIssue,
  MAX_TOOL_ERROR_CHARS,
  type ValidationIssue,
} from '../tool-call-issues.js';
import { MAX_ENRICHMENT_CHARS } from '../opencode-plugin/tool-call-guidance.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';
import { MEMORY_SEARCH_CALLER_TIMEOUT_MS } from '../../ui/memory-search-contract.js';
import { branchHeadQuery, gitHeadFields, parseBranchHead, readBranchHead, readGitHead } from '../../utils/git-head.js';
import { retainTextHeadTail } from '../../shared/text-truncation.js';

interface PiMessage {
  role?: string;
  content?: unknown;
  timestamp?: number;
  stopReason?: string;
  isError?: boolean;
  toolName?: string;
  toolCallId?: string;
}
interface PiSessionEntry {
  type?: string;
  id?: string;
  message?: PiMessage;
}
interface PiContext {
  cwd: string;
  sessionManager: {
    getSessionId(): string;
    getBranch?(): ReadonlyArray<PiSessionEntry>;
  };
  hasUI?: boolean;
  ui?: { notify(message: string, level: 'warning' | 'info'): void };
}
interface PiEvent {
  prompt?: string;
  systemPrompt?: string;
  message?: PiMessage;
  messages?: PiMessage[];
  toolName?: string;
  toolCallId?: string;
  input?: unknown;
  content?: unknown;
  isError?: boolean;
}
interface PiTool {
  name: string;
  label: string;
  description: string;
  parameters: TSchema;
  execute(toolCallId: string, params: Record<string, unknown>, signal?: AbortSignal,
    onUpdate?: unknown, ctx?: Pick<PiContext, 'cwd'>): Promise<{
    content: Array<{ type: 'text'; text: string }>;
    details: Record<string, never>;
  }>;
}
/** The stable public SDK surface used here; no host runtime is bundled. */
export interface PiExtensionAPI {
  on(event: string, handler: (event: PiEvent, context: PiContext) => unknown): void;
  registerTool(tool: PiTool): void;
}

interface Session {
  id: string;
  cwd: string;
  memory?: { scope: string; request: Promise<string> };
  anchored: boolean;
  excluded: boolean;
  queue: Promise<void>;
  lastAssistant: string;
  replyFinished: boolean;
  needsSummary: boolean;
  entryId?: string;
  initialized: boolean;
  pendingToolHints: Map<string, ValidationIssue[]>;
  capturedToolResults: Set<string>;
  rules?: RuleQuery;
}

interface RuleQuery {
  q: string;
  files?: string[];
  result?: Promise<string>;
}

// The hint block shares OpenCode's same-turn guidance budget, so a system
// prompt addition never exceeds what the OpenCode plugin already injects.
const MAX_PI_HINT_CHARS = MAX_ENRICHMENT_CHARS;
// The header and footer take about 130 of those characters, leaving room for
// roughly five or six issue lines: three per tool lets a second tool's hint
// still fit, and lines past the budget are skipped, so keeping more than five
// pending tools would only hold hints that cannot render.
const MAX_PI_HINT_ISSUES_PER_TOOL = 3;
const MAX_PI_HINTS = 5;
// Memory bound for the message_end/tool_result dedup set. Both events for one
// call arrive back to back, so a window of the 200 most recent call ids is far
// wider than the gap it has to cover; an evicted id can at worst let one
// duplicate observation through, never drop one.
const MAX_CAPTURED_TOOL_RESULTS = 200;

function normalizeToolCallId(id: unknown): string | undefined {
  return typeof id === 'string' && id.length > 0 ? id : undefined;
}

function claimToolCallId(session: Session, toolCallId: string | undefined): boolean {
  if (!toolCallId) return true;
  if (session.capturedToolResults.has(toolCallId)) return false;
  session.capturedToolResults.add(toolCallId);
  while (session.capturedToolResults.size > MAX_CAPTURED_TOOL_RESULTS) {
    const oldest = session.capturedToolResults.values().next().value;
    if (oldest === undefined) break;
    session.capturedToolResults.delete(oldest);
  }
  return true;
}

function rememberToolHint(session: Session, toolName: string, issues: readonly ValidationIssue[]): void {
  session.pendingToolHints.delete(toolName);
  session.pendingToolHints.set(toolName, issues.slice(0, MAX_PI_HINT_ISSUES_PER_TOOL));
  while (session.pendingToolHints.size > MAX_PI_HINTS) {
    const oldest = session.pendingToolHints.keys().next().value;
    if (oldest === undefined) break;
    session.pendingToolHints.delete(oldest);
  }
}

function renderToolHint(hints: Map<string, ValidationIssue[]>): string | undefined {
  if (hints.size === 0) return undefined;
  const header = '<claude-mem-tool-hint>\nThe previous tool call was rejected.\n';
  const footer = '\nReissue the call with corrected arguments.\n</claude-mem-tool-hint>';
  const lines: string[] = [];
  let linesLength = 0;
  for (const [rawTool, issues] of Array.from(hints.entries()).reverse()) {
    const tool = /^[A-Za-z0-9_.-]{1,64}$/.test(rawTool) ? rawTool : 'tool';
    for (const issue of issues) {
      const path = /^[A-Za-z0-9_.\[\]-]{1,120}$/.test(issue.path) ? issue.path : 'root';
      const line = `${tool}: ${path}: ${classifyValidationIssue(issue.message)}`;
      const added = lines.length > 0 ? line.length + 1 : line.length;
      if (header.length + linesLength + added + footer.length > MAX_PI_HINT_CHARS) continue;
      lines.push(line);
      linesLength += added;
    }
  }
  if (lines.length === 0) return undefined;
  return `${header}${lines.join('\n')}${footer}`;
}

/** Original text-only extraction from husniadil/pi-mem; image payloads stay out. */
export function extractTextContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((block): block is { type: 'text'; text: string } =>
    !!block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text).join('\n');
}

// Pi's native file tools call the path argument `path`.
function captureToolInput(toolName: string, input: unknown): unknown {
  if (!['read', 'write', 'edit'].includes(toolName)
    || !input || typeof input !== 'object' || Array.isArray(input)) return input;
  const fields = input as Record<string, unknown>;
  if (typeof fields.file_path === 'string' && fields.file_path.length > 0) return input;
  return typeof fields.path === 'string' ? { ...fields, file_path: fields.path } : input;
}

// Only explicit file arguments belong in rule queries, never tool output or edit text.
function ruleFiles(input: unknown): string[] {
  const paths = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value !== 'string') return;
    const path = value.trim();
    if (path && !/^[a-z]+:\/\//i.test(path) && stripMemoryTags(path) === path) paths.add(path);
  };
  const addFile = (item: unknown) => {
    if (!item || typeof item !== 'object') return;
    const fields = item as Record<string, unknown>;
    add(fields.file_path ?? fields.filePath ?? fields.path);
  };
  addFile(input);
  const fields = input as { filePaths?: unknown; edits?: unknown } | undefined;
  if (Array.isArray(fields?.filePaths)) fields.filePaths.forEach(add);
  if (Array.isArray(fields?.edits)) fields.edits.forEach(addFile);
  return [...paths];
}

// Check the active branch on each request. Reading all refs is only needed
// when fetching a new startup block, never on a cache hit or a tool call.
function checkoutHead(cwd?: string) {
  if (!readHarnessBooleanSetting('CLAUDE_MEM_BRANCH_SCOPED_MEMORY', true)) return null;
  const head = readGitHead(cwd);
  return head && parseBranchHead(head.repoRoot, head.branch, head.commitSha);
}

// Keep the provider's cached prompt stable across commits on the same branch.
function checkoutScope(cwd: string): string {
  const head = checkoutHead(cwd);
  return head ? JSON.stringify([head.repoRoot, head.branch]) : '';
}

export default function claudeMemPi(pi: PiExtensionAPI): void {
  const worker = createHarnessWorkerClient();
  /**
   * The worker's section of saved rules for this turn, or ''. It is used whole:
   * a rule can span lines, and the last line counts the rules that did not fit.
   * `transient`, because Pi builds the system message again for every model
   * call: the worker must offer the same rules again for the next one.
   */
  async function matchRules(session: Session, { q, files }: RuleQuery): Promise<string> {
    // One character is never a subject, so it matches no rule (RuleWordMatcher.ts).
    if (q.length < 2 && !files?.length) return '';
    try {
      const response = await worker.post('/api/context/rules', { q, cwd: session.cwd, files, sessionId: session.id, transient: true });
      const data = await response.json() as { context?: unknown } | null;
      return typeof data?.context === 'string' ? data.context.trim() : '';
    } catch {
      return ''; // Optional recall must never disarm capture.
    }
  }
  let current: Session | undefined;
  let notificationShown = false;
  const ownsCapture = (session: Session, ctx: PiContext): boolean =>
    current === session && ctx.sessionManager.getSessionId() === session.id && ctx.cwd === session.cwd;
  const warn = (ctx: PiContext, error: unknown): void => {
    if (!notificationShown && ctx.hasUI && ctx.ui) {
      ctx.ui.notify('Claude-Mem is unavailable. Run npx claude-mem doctor. ' + String(error), 'warning');
      notificationShown = true;
    }
  };
  const enqueue = (session: Session, ctx: PiContext, task: () => Promise<void>): Promise<void> => {
    // Ownership is checked when work is admitted, not when it runs: admitted
    // work posts under its own session id and cwd, so an old session's last
    // observations and summary still land after a switch.
    session.queue = session.queue.then(task).catch(error => warn(ctx, error));
    return session.queue;
  };
  function startupMemory(session: Session, ctx: PiContext) {
    const scope = checkoutScope(session.cwd);
    if (session.memory?.scope === scope) return session.memory;
    const query = new URLSearchParams(branchHeadQuery(scope ? readBranchHead(session.cwd) : null));
    query.set('cwd', session.cwd);
    query.set('sessionId', session.id);
    // Keep the same source filter on a branch switch as on session_start (#4251).
    if (!readHarnessBooleanSetting('CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES', false)) {
      query.set('platform_source', 'pi');
    }
    const request = worker.context(query).then(text => {
      // The checkout may have changed again while the worker rendered context.
      return checkoutScope(session.cwd) === scope ? text.trim() : '';
    }, error => {
      if (current === session) warn(ctx, error);
      return '';
    });
    session.memory = { scope, request };
    return session.memory;
  }
  const begin = async (_event: PiEvent, ctx: PiContext): Promise<void> => {
    const id = ctx.sessionManager.getSessionId();
    if (!id || !ctx.cwd) { current = undefined; return; }
    const session: Session = {
      id, cwd: ctx.cwd, anchored: false, excluded: false,
      queue: Promise.resolve(), lastAssistant: '', replyFinished: false, needsSummary: false, initialized: false,
      pendingToolHints: new Map(), capturedToolResults: new Set(),
    };
    current = session;
    notificationShown = false;
    worker.reset();
    try {
      await worker.ready();
      await startupMemory(session, ctx).request;
    } catch (error) { warn(ctx, error); }
  };
  pi.on('session_start', begin);
  // Pi <=0.74 emitted these separately. Current Pi sends session_start for all three.
  pi.on('session_switch', begin);
  pi.on('session_fork', begin);

  const resetTurn = (_event: PiEvent, ctx: PiContext): Promise<void> | undefined => {
    const session = current;
    if (!session || !ownsCapture(session, ctx)) return;
    return enqueue(session, ctx, async () => {
      session.rules = undefined;
      session.entryId = undefined;
      session.initialized = false;
      session.anchored = false;
      session.excluded = true;
      session.needsSummary = false;
      session.lastAssistant = '';
      session.pendingToolHints.clear();
      session.capturedToolResults.clear();
    });
  };
  pi.on('before_agent_start', resetTurn);
  pi.on('session_tree', resetTurn);

  // Pi 1.0.2/1.0.4 await user persistence before this request-time hook.
  // sdk.ts transformContext -> ExtensionRunner.emitContext (full system phase):
  // https://github.com/earendil-works/pi/blob/7c10bd4337495ee613f2224843ecdf349b80d1df/packages/coding-agent/src/core/sdk.ts#L418
  // before_agent_start and user message_end are too early for a persisted ID.
  pi.on('context_with_system', async (event, ctx) => {
    const session = current;
    const messages = event.messages;
    if (!session) return;
    // Find the system message by role: a custom message an extension sends
    // from before_agent_start or session_start is flushed ahead of it.
    const systemIndex = Array.isArray(messages) ? messages.findIndex(message => message?.role === 'system') : -1;
    const system = Array.isArray(messages) ? messages[systemIndex] : undefined;
    if (!Array.isArray(messages) || !system || typeof system.content !== 'string') {
      await resetTurn(event, ctx);
      return;
    }
    const base = system.content;
    // Images never leave Pi; an image-only turn has no automatic text capture.
    // Other extensions may add per-request context to the outgoing messages: a
    // user-role message after the prompt, or extra text on the prompt itself. The
    // request's prompt is therefore the user message carrying the persisted
    // entry's timestamp, not whichever user message comes last.
    const selectEntry = (): { entry: PiSessionEntry; prompt: string } | undefined => {
      if (!ownsCapture(session, ctx) || typeof ctx.sessionManager.getBranch !== 'function') return;
      const branch = ctx.sessionManager.getBranch();
      if (!Array.isArray(branch)) return;
      const entry = [...branch].reverse().find(item => item.type === 'message' && item.message?.role === 'user');
      // Timestamp/text only validate correspondence with the real request.
      // The identity always comes from the persisted active-branch entry.id.
      if (!entry || typeof entry.id !== 'string' || !/^[^\s\x00-\x1f\x7f]{1,256}$/.test(entry.id)) return;
      const stamped = entry.message?.timestamp;
      if (typeof stamped !== 'number' || !Number.isFinite(stamped)) return;
      const prompt = extractTextContent(entry.message?.content);
      // Compaction in the middle of a run can replace the prompt with a summary.
      // The turn was matched when it was admitted, so its entry ID is enough then.
      const compacted = branch.slice(branch.indexOf(entry) + 1).some(item => item.type === 'compaction');
      if (compacted && session.initialized && session.entryId === entry.id) return { entry, prompt };
      const user = [...messages].reverse().find(message => message.role === 'user' && message.timestamp === stamped
        && extractTextContent(message.content).startsWith(prompt));
      if (!user) return;
      return { entry, prompt };
    };
    await enqueue(session, ctx, async () => {
      try {
        const selected = selectEntry();
        if (!selected || !selected.prompt.trim()) {
          session.anchored = false;
          session.excluded = true;
          session.initialized = false;
          session.rules = undefined;
          return;
        }
        const { entry, prompt } = selected;
        if (session.entryId !== entry.id) {
          session.rules = undefined;
          session.entryId = entry.id;
          session.initialized = false;
          session.anchored = false;
          session.excluded = true;
          session.needsSummary = false;
          session.lastAssistant = '';
          session.pendingToolHints.clear();
          session.capturedToolResults.clear();
        }
        if (session.initialized) return;
        // A legacy worker ignores unknown init fields. Probe without creating
        // a prompt/session so it cannot silently admit a text-based turn.
        const capability = await (await worker.request('/api/sessions/native-prompt-capability')).json() as {
          nativePromptId?: number;
          dynamicRules?: number;
        };
        if (capability.nativePromptId !== 1) throw new Error('Upgrade the worker for native Pi prompt capture.');
        if (selectEntry()?.entry.id !== entry.id) return;
        const response = await worker.post('/api/sessions/init', {
          contentSessionId: session.id, cwd: session.cwd, prompt, platformSource: 'pi', nativePromptId: entry.id,
          telemetryPromptEpochMs: entry.message!.timestamp,
        });
        const result = await response.json() as {
          skipped?: boolean; reason?: string; sessionDbId?: number;
          nativePromptId?: string; nativePromptCurrent?: boolean;
        };
        if (selectEntry()?.entry.id !== entry.id) return;
        if (result.skipped === true && result.reason !== 'duplicate') {
          // The same worker privacy/project gates run before exposing memory.
          session.initialized = true;
          session.excluded = true;
          return;
        }
        if (result.nativePromptId !== entry.id || typeof result.sessionDbId !== 'number') {
          throw new Error('The worker did not acknowledge the persisted Pi user-entry ID.');
        }
        session.initialized = true;
        // Older branch retries must not attach tools to a newer worker turn.
        session.anchored = result.nativePromptCurrent === true;
        session.excluded = !session.anchored;
        session.needsSummary = session.anchored;
        if (capability.dynamicRules === 1 && session.anchored) {
          const q = stripMemoryTags(prompt);
          if (q) session.rules = { q };
        }
      } catch (error) {
        session.anchored = false;
        session.excluded = true;
        session.initialized = false;
        session.rules = undefined;
        throw error;
      }
    });
    if (current !== session) return;
    // Match outside the capture queue. A new turn or file replaces the entire
    // query, so even a late response cannot populate its successor.
    const rules = session.rules;
    let rulesSection = '';
    if (rules && session.anchored && !session.excluded) {
      rulesSection = await (rules.result ??= matchRules(session, rules));
      if (current !== session || session.rules !== rules) return;
    }
    const block = session.anchored && !session.excluded && session.memory ? startupMemory(session, ctx) : undefined;
    const memory = block ? await block.request : '';
    if (rules || block) {
      if (current !== session || session.rules !== rules || (block && session.memory !== block)) return;
      try {
        if (selectEntry()?.entry.id !== session.entryId) return;
      } catch { return; }
    }
    const hintEnabled = readHarnessBooleanSetting('CLAUDE_MEM_PI_TOOL_HINT_ENABLED', false);
    const hint = session.anchored && !session.excluded && hintEnabled
      ? renderToolHint(session.pendingToolHints)
      : undefined;
    session.pendingToolHints.clear();
    const wantsContext = session.anchored && !session.excluded && memory.length > 0;
    const wantsRules = session.anchored && !session.excluded && rulesSection.length > 0;
    if (!wantsContext && !wantsRules && !hint) return;
    const injected = [...messages];
    let content = base;
    if (wantsContext) {
      content += '\n\n<claude-mem-context>\n' + memory + '\n</claude-mem-context>';
    }
    if (wantsRules) {
      content += '\n\n<claude-mem-rules>\n' + rulesSection + '\n</claude-mem-rules>';
    }
    if (hint) {
      content += '\n\n' + hint;
    }
    injected[systemIndex] = { ...system, content };
    return { messages: injected };
  });

  pi.on('tool_result', (event, ctx) => {
    const telemetryToolEpochMs = Date.now();
    const session = current;
    if (!session || !ownsCapture(session, ctx) || !event.toolName || event.toolName.startsWith('mem_')) return;
    const toolCallId = normalizeToolCallId(event.toolCallId);
    if (!claimToolCallId(session, toolCallId)) return;
    // Strip complete private/context regions before the size cap can remove
    // their closing tag and make the worker see an ordinary unclosed tag.
    const text = stripMemoryTags(extractTextContent(event.content));
    const toolName = canonicalCaptureToolName(event.toolName);
    const toolInput = captureToolInput(event.toolName, event.input);
    const qualified = event.isError === true ? buildQualifiedToolError(text) : undefined;
    const head = gitHeadFields(session.cwd);
    return enqueue(session, ctx, async () => {
      if (!session.anchored || session.excluded) return;
      if (session.rules && ['Read', 'Edit', 'Write'].includes(toolName)) {
        const files = event.isError ? [] : ruleFiles(toolInput);
        session.rules = { q: session.rules.q, files: files.length ? files : undefined };
      }
      if (qualified?.validationIssues?.length && readHarnessBooleanSetting('CLAUDE_MEM_PI_TOOL_HINT_ENABLED', false)) {
        rememberToolHint(session, toolName, qualified.validationIssues);
      } else {
        session.pendingToolHints.delete(toolName);
      }
      await worker.post('/api/sessions/observations', {
        contentSessionId: session.id, cwd: session.cwd, platformSource: 'pi', ...head,
        tool_name: toolName, tool_input: toolInput,
        // Whole code points only: a lone surrogate has no UTF-8 form and lands as U+FFFD.
        tool_response: qualified ?? retainTextHeadTail(text, MAX_TOOL_ERROR_CHARS, 0).head,
        tool_use_id: toolCallId,
        telemetryToolEpochMs,
      });
    });
  });
  pi.on('message_end', (event, ctx) => {
    const session = current;
    if (!session || !ownsCapture(session, ctx)) return;
    const message = event.message;
    if (message?.role === 'assistant') {
      // An interrupted reply has no text; keep the last text the turn produced.
      session.lastAssistant = extractTextContent(message.content) || session.lastAssistant;
      session.replyFinished = message.stopReason === 'stop';
      return;
    }
    // Pi delivers a queued message in the same run, with no agent_end after the reply before it.
    if (message?.role === 'user' && session.replyFinished) return summarize(event, ctx);
    if (message?.role !== 'toolResult' || message.isError !== true) return;
    if (!message.toolName || message.toolName.startsWith('mem_')) return;
    const toolCallId = normalizeToolCallId(message.toolCallId);
    if (!claimToolCallId(session, toolCallId)) return;
    const toolName = canonicalCaptureToolName(message.toolName);
    const text = stripMemoryTags(extractTextContent(message.content));
    const qualified = buildQualifiedToolError(text);
    const telemetryToolEpochMs = typeof message.timestamp === 'number' && Number.isFinite(message.timestamp)
      ? message.timestamp
      : Date.now();
    const head = gitHeadFields(session.cwd);
    return enqueue(session, ctx, async () => {
      if (!session.anchored || session.excluded) return;
      // message_end may claim a rejected call before tool_result. Drop both
      // the last filename and its cached match, preserving the turn prompt.
      if (session.rules && ['Read', 'Edit', 'Write'].includes(toolName)) {
        session.rules = { q: session.rules.q };
      }
      if (qualified.validationIssues?.length && readHarnessBooleanSetting('CLAUDE_MEM_PI_TOOL_HINT_ENABLED', false)) {
        rememberToolHint(session, toolName, qualified.validationIssues);
      } else {
        session.pendingToolHints.delete(toolName);
      }
      await worker.post('/api/sessions/observations', {
        contentSessionId: session.id, cwd: session.cwd, platformSource: 'pi', ...head,
        tool_name: toolName, tool_input: {},
        tool_response: qualified,
        tool_use_id: toolCallId,
        telemetryToolEpochMs,
      });
    });
  });
  const summarize = (_event: PiEvent, ctx: PiContext): Promise<void> | undefined => {
    const session = current;
    if (!session || !ownsCapture(session, ctx)) return;
    const head = gitHeadFields(session.cwd);
    return enqueue(session, ctx, async () => {
      if (!session.anchored || session.excluded || !session.needsSummary) return;
      // Consume the live handoff before sending: later lifecycle callbacks must
      // not replay this turn after a refusal or an ambiguous transport failure.
      session.needsSummary = false;
      await worker.post('/api/sessions/summarize', {
        contentSessionId: session.id, cwd: session.cwd, platformSource: 'pi', ...head,
        last_assistant_message: session.lastAssistant,
      });
    });
  };
  pi.on('agent_end', (event, ctx) => {
    // Pi may retry a failed or cut-off reply after agent_end; agent_settled follows the last attempt.
    const stopReason = event.messages?.at(-1)?.stopReason;
    if (stopReason === 'error' || stopReason === 'length') return;
    return summarize(event, ctx);
  });
  pi.on('agent_settled', summarize);
  pi.on('session_shutdown', (_event, ctx) => summarize(_event, ctx));

  const tool = (name: string, label: string, description: string, parameters: TSchema,
    execute: (params: Record<string, unknown>, signal?: AbortSignal, cwd?: string) => Promise<Response>): void => {
    pi.registerTool({
      name, label, description, parameters,
      async execute(_id, params, signal, _onUpdate, ctx) {
        try {
          const response = await execute(params, signal, ctx?.cwd ?? current?.cwd);
          const raw = await response.text();
          let text = raw;
          try {
            const result = JSON.parse(raw) as { content?: Array<{ type: string; text?: string }> };
            if (Array.isArray(result.content)) text = extractTextContent(result.content);
          } catch { /* Context and formatted indices may be plain text. */ }
          return { content: [{ type: 'text', text }], details: {} };
        } catch (error) {
          return { content: [{ type: 'text', text: 'Memory request failed: ' + String(error) }], details: {} };
        }
      },
    });
  };
  const limit = Type.Optional(Type.Integer({ minimum: 1, maximum: 50 }));
  tool('mem_search', 'Smart search (default)', nativeSearchDescription('mem_'),
    Type.Object({ query: Type.String(), limit }), (params, signal, cwd) => {
      const query = new URLSearchParams({ query: String(params.query), limit: String(params.limit ?? 10) });
      return worker.request('/api/search?' + query + branchHeadQuery(checkoutHead(cwd)), { signal }, MEMORY_SEARCH_CALLER_TIMEOUT_MS);
    });
  tool('mem_timeline', 'Memory timeline', 'Inspect the neighborhood of an observation ID or search query. Supply anchor or query.',
    Type.Object({
      anchor: Type.Optional(Type.Union([Type.Integer(), Type.String()])),
      query: Type.Optional(Type.String()), depth_before: Type.Optional(Type.Integer({ minimum: 0, maximum: 50 })),
      depth_after: Type.Optional(Type.Integer({ minimum: 0, maximum: 50 })), project: Type.Optional(Type.String()),
    }), (params, signal, cwd) => {
      if ((params.anchor === undefined) === (params.query === undefined)) throw new Error('Supply exactly one of anchor or query.');
      const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value !== undefined).map(([key, value]): [string, string] => [key, String(value)]));
      return worker.request('/api/timeline?' + query + branchHeadQuery(checkoutHead(cwd)), { signal }, MEMORY_SEARCH_CALLER_TIMEOUT_MS);
    });
  tool('mem_get_observations', 'Memory observations', 'Fetch full records for IDs found by mem_search.',
    Type.Object({ ids: Type.Array(Type.Integer({ minimum: 1 }), { minItems: 1, maxItems: 100 }) }),
    (params, signal) => worker.request('/api/observations/batch', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params), signal,
    }, MEMORY_SEARCH_CALLER_TIMEOUT_MS));
}

