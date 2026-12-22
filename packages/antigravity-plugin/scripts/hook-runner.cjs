#!/usr/bin/env node
'use strict';

/**
 * Portable, pure-Node 18+ hook runner for the CMEM Antigravity Marketplace plugin.
 *
 * Guarantees:
 *   - Zero Bun dependency, zero native addons, zero hardcoded absolute paths.
 *   - Strict Antigravity protojson stdout:
 *       Stop / summarize -> {"decision":""}
 *       SessionStart / PreInvocation context -> {"injectSteps":[...]} or {}
 *       PostToolUse / PostInvocation -> {}
 *   - Fail-open contract: always exits 0 with valid protojson even when the
 *     worker is offline, slow, or unreachable.
 *   - WS-1 capture hygiene:
 *       * rootConversationId subagent lineage & subagent SessionStart suppression
 *       * UI-noise tool skip (update_focus, update_steps, ask_question, list_plugin_accounts, read-only manage_task)
 *       * Recursive CMEM/Claude-Mem read call filtering (search, timeline, get_observations, smart_outline)
 *       * Workspace-less brain/<uuid>/scratch scoping -> antigravity-general
 *       * transcript_full.jsonl -> transcript.jsonl fallback
 *       * Pre-spool <private> stripping, fast regex secret redaction, and 8KB head/tail size cap
 *       * Cross-plugin double-capture deduplication lock
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  readWorkerConfig,
  httpJsonRequest,
  triggerBackgroundBootstrap,
} = require('./worker-bootstrap.cjs');

const DEFAULT_RESULT_MAX_CHARS = 8192;
const OVERSIZE_MARKER = '\n<elided reason="oversize" />\n';
const FIRE_AND_FORGET_TIMEOUT_MS = 250;
const CONTEXT_TIMEOUT_MS = 1500;
const STDIN_SAFETY_TIMEOUT_MS = 2000;
const DEDUP_TTL_MS = 30 * 1000;

const UI_NOISE_TOOLS = new Set([
  'update_focus',
  'update_steps',
  'ask_question',
  'list_plugin_accounts',
]);

const RECURSIVE_MEMORY_TOOLS = new Set([
  'search',
  'timeline',
  'get_observations',
  'get_summaries',
  'get_tool_uses',
  'get_transcript_segment',
  'reobserve_transcript',
  'save_meta_observation',
  'session_start_context',
  'observation_search',
  'observation_context',
  'memory_search',
  'memory_context',
  'get_review_stack',
  'import_review_cards',
  'smart_outline',
  'mem_search',
  'dumb_search',
]);

const MEMORY_MCP_SERVERS = [
  'claude-mem_claude-mem',
  'claude-mem_cmem',
  'cmem_claude-mem',
  'cmem_cmem',
  'claude-mem-ro',
  'claude-mem',
  'claude_mem',
  'mcp-search',
  'mcp_search',
  'cmem',
].sort((a, b) => b.length - a.length);

const CLAUDE_MEM_SERVER_RE = /(?:^|[-_:./])(?:claude[-_]mem|mcp[-_]search|cmem)(?:$|[-_:./])/i;
const BRAIN_SCRATCH_RE = /(?:^|[\\/])(?:\.gemini[\\/])?antigravity(?:-(?:cli|ide))?[\\/]brain[\\/][^\\/]+[\\/]scratch[\\/]?$/i;
const PRIVATE_TAG_RE = /<private\b[^>]*>[\s\S]*?<\/private>/gi;
const CONTEXT_TAG_RE = /<claude-mem-context\b[^>]*>[\s\S]*?<\/claude-mem-context>/gi;
const SYSTEM_REMINDER_RE = /<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder>/gi;
const MAX_TRANSCRIPT_TAIL_BYTES = 512 * 1024;
const ANSI_RE = /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g;

const SECRET_PATTERNS = [
  { name: 'private_key_pem', regex: /-----BEGIN (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g },
  { name: 'url_credentials', regex: /(?<=\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@'"<>]*:)(?![${<])[^\s/@'"<>]+(?=@)/gi },
  { name: 'aws_access_key', regex: /(?:AKIA|ASIA)[0-9A-Z]{16}/g },
  { name: 'aws_secret_key', regex: /(?<=(?:aws_secret_access_key|\bSecretAccessKey)(?:\\{0,3}["'])?\s{0,8}[=:]\s{0,8}(?:\\{0,3}["'])?)[A-Za-z0-9/+=]{40}/gi },
  { name: 'github_pat', regex: /\bgh[oprsu]_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{82}\b/g },
  { name: 'anthropic_key', regex: /\bsk-ant-[A-Za-z0-9_-]{20,}(?!\w)/g },
  { name: 'openai_key', regex: /\bsk-(?!ant-)[A-Za-z0-9_-]{20,}(?!\w)/g },
  { name: 'google_api_key', regex: /\bAIza[0-9A-Za-z_-]{35}(?!\w)/g },
  { name: 'google_oauth_token', regex: /\bya29\.(?:c\.)?[0-9A-Za-z_-]{20,}(?!\w)/g },
  { name: 'stripe_key', regex: /\b(?:(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{24,}|whsec_[A-Za-z0-9]{32,})\b/g },
  { name: 'slack_token', regex: /\b(?:xox[abeprs]|xapp)-[A-Za-z0-9-]{10,}(?!\w)/g },
  { name: 'jwt', regex: /\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?!\w)/g },
  { name: 'npm_token', regex: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { name: 'claude_mem_key', regex: /\b(?:cmem|cm_pro)_[A-Za-z0-9_-]{16,}(?!\w)/g },
  { name: 'bearer_token', regex: /(?<=\bAuthorization\s{0,4}:\s{0,4}Bearer\s{1,4})[A-Za-z0-9._\-+/=~]{16,}/gi },
  { name: 'cookie_header', regex: /(?<=\b(?:set-)?cookie\s{0,4}:\s{0,4})[^\r\n"'`<>]{8,}/gi },
];

function stringOrUndefined(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function unwrapUserInput(text) {
  if (typeof text !== 'string') return '';
  const hasPrivate = /<private\b/i.test(text);
  const stripped = text
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, '')
    .trim();
  const match = /^<USER_REQUEST>([\s\S]*)<\/USER_REQUEST>$/.exec(stripped);
  const inner = match ? match[1].trim() : stripped;
  return hasPrivate && !/<private\b/i.test(inner) ? text.trim() : inner;
}

function normalizeToolName(rawName, toolInput) {
  let toolName = rawName;
  let normalizedInput = toolInput;
  if (toolName === 'call_mcp_tool' && toolInput && typeof toolInput === 'object' && !Array.isArray(toolInput)) {
    const server = stringOrUndefined(toolInput.ServerName);
    const tool = stringOrUndefined(toolInput.ToolName);
    if (server && tool) {
      toolName = `mcp__${server}__${tool}`;
      normalizedInput = toolInput.Arguments ?? {};
    }
  }
  if (typeof toolName === 'string') {
    for (const server of MEMORY_MCP_SERVERS) {
      const prefix = `mcp_${server}_`;
      if (toolName.startsWith(prefix) && toolName.length > prefix.length) {
        toolName = `mcp__${server}__${toolName.slice(prefix.length)}`;
        break;
      }
    }
  }
  return { toolName, toolInput: normalizedInput };
}

function isUiNoiseTool(toolName, toolInput) {
  if (!toolName) return false;
  if (UI_NOISE_TOOLS.has(toolName)) return true;
  if (toolName === 'manage_task' && toolInput && typeof toolInput === 'object' && !Array.isArray(toolInput)) {
    const rawAction = toolInput.Action ?? toolInput.action;
    const action = typeof rawAction === 'string' ? rawAction.trim().toLowerCase() : '';
    if (action === 'list' || action === 'status') return true;
  }
  return false;
}

function isRecursiveMemoryTool(toolName) {
  if (!toolName || typeof toolName !== 'string') return false;
  if (toolName.startsWith('memory_')) return true;
  if (!toolName.startsWith('mcp__')) return false;
  const parts = toolName.split('__');
  if (parts.length < 3 || !CLAUDE_MEM_SERVER_RE.test(parts[1])) return false;
  return RECURSIVE_MEMORY_TOOLS.has(parts.slice(2).join('__'));
}

function detectAntigravitySurface(raw) {
  const candidates = [raw.transcriptPath, raw.transcript_path, raw.artifactDirectoryPath, raw.cwd];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate) continue;
    const normalized = candidate.replace(/\\/g, '/').toLowerCase();
    if (normalized.includes('/.gemini/antigravity-cli/')) return 'antigravity-cli';
    if (normalized.includes('/.gemini/antigravity-ide/')) return 'antigravity-ide';
    if (normalized.includes('/.gemini/antigravity/')) return 'antigravity-app';
  }
  return 'antigravity-cli';
}

function isBrainScratchPath(cwd) {
  return typeof cwd === 'string' && BRAIN_SCRATCH_RE.test(cwd.trim());
}

function resolveProjectName(cwd, workspaceLess, env = process.env) {
  if (workspaceLess || isBrainScratchPath(cwd)) {
    return stringOrUndefined(env.CLAUDE_MEM_ANTIGRAVITY_GENERAL_PROJECT) || 'antigravity-general';
  }
  if (!cwd || typeof cwd !== 'string') return 'unknown-project';
  const cleaned = cwd.replace(/[\\/]+$/, '');
  return path.basename(cleaned) || 'unknown-project';
}

function resolveTranscriptPath(transcriptPath) {
  const candidate = stringOrUndefined(transcriptPath);
  if (!candidate) return undefined;
  if (fs.existsSync(candidate)) return candidate;
  if (path.basename(candidate) === 'transcript_full.jsonl') {
    const compact = path.join(path.dirname(candidate), 'transcript.jsonl');
    if (fs.existsSync(compact)) return compact;
  }
  return candidate;
}

function redactText(text, env = process.env) {
  if (typeof text !== 'string') return text;
  if (env.CLAUDE_MEM_REDACT_ENABLED === 'false') return text;
  let result = text;
  for (const { name, regex } of SECRET_PATTERNS) {
    regex.lastIndex = 0;
    result = result.replace(regex, `<redacted type='${name}'/>`);
  }
  return result;
}

function stripMemoryTags(text) {
  if (typeof text !== 'string') return text;
  return text
    .replace(PRIVATE_TAG_RE, '')
    .replace(CONTEXT_TAG_RE, '')
    .replace(SYSTEM_REMINDER_RE, '');
}

function capTextHeadTail(text, maxChars = DEFAULT_RESULT_MAX_CHARS) {
  if (typeof text !== 'string' || text.length <= maxChars) return text;
  const head = Math.max(1, Math.floor(maxChars / 2));
  const tail = Math.max(1, maxChars - head);
  return text.slice(0, head) + OVERSIZE_MARKER + text.slice(-tail);
}

function sanitizeToolResult(value, maxChars = DEFAULT_RESULT_MAX_CHARS, env = process.env) {
  if (typeof value === 'string') {
    const stripped = stripMemoryTags(value);
    const redacted = redactText(stripped, env);
    return capTextHeadTail(redacted, maxChars);
  }
  if (value !== null && typeof value === 'object') {
    const serialized = JSON.stringify(value);
    if (typeof serialized !== 'string') return value;
    const stripped = stripMemoryTags(serialized);
    const redacted = redactText(stripped, env);
    if (redacted.length > maxChars || redacted !== serialized) {
      if (redacted.length > maxChars) return capTextHeadTail(redacted, maxChars);
      try {
        return JSON.parse(redacted);
      } catch {
        return redacted;
      }
    }
    return value;
  }
  return value;
}

function buildDedupKey(event, raw) {
  const conv = stringOrUndefined(raw.conversationId) || stringOrUndefined(raw.session_id);
  if (!conv) return null;
  if (event === 'observation' && raw.toolCall) {
    const step = raw.stepIdx ?? raw.toolCall.id;
    if (step === undefined || step === null) return null;
    return `${conv}:posttool:${step}`;
  }
  if (event === 'observation' && raw.invocationNum !== undefined) {
    return `${conv}:postinv:${raw.invocationNum}:${raw.initialNumSteps ?? ''}`;
  }
  if (event === 'session-init' && raw.invocationNum !== undefined) {
    return `${conv}:preinv:${raw.invocationNum}:${raw.initialNumSteps ?? ''}`;
  }
  if (event === 'context') {
    return `${conv}:sessionstart`;
  }
  if (event === 'summarize') {
    return `${conv}:stop:${raw.executionNum ?? ''}:${raw.terminationReason ?? ''}`;
  }
  return null;
}

function pruneExpiredDedupLocks(dedupDir, nowMs) {
  try {
    const entries = fs.readdirSync(dedupDir);
    if (entries.length < 32) return;
    for (const name of entries) {
      if (!name.endsWith('.lock')) continue;
      const fullPath = path.join(dedupDir, name);
      try {
        const stat = fs.statSync(fullPath);
        if (nowMs - stat.mtimeMs > DEDUP_TTL_MS) fs.unlinkSync(fullPath);
      } catch {
        // Ignore racing deletion.
      }
    }
  } catch {
    // Ignore unreadable dedup dir.
  }
}

/**
 * Atomic cross-process dedup lock preventing duplicate capture when both
 * legacy ~/.gemini/config/plugins/claude-mem and Marketplace `cmem` fire.
 */
function claimDedupSlot(dedupKey, pluginDataDir, nowMs = Date.now()) {
  if (!dedupKey) return true;
  const dedupDir = path.join(pluginDataDir, 'dedup');
  const hash = crypto.createHash('sha256').update(dedupKey).digest('hex').slice(0, 32);
  const lockFile = path.join(dedupDir, `${hash}.lock`);
  try {
    fs.mkdirSync(dedupDir, { recursive: true });
    pruneExpiredDedupLocks(dedupDir, nowMs);
    try {
      const stat = fs.statSync(lockFile);
      if (nowMs - stat.mtimeMs > DEDUP_TTL_MS) {
        fs.unlinkSync(lockFile);
      }
    } catch {
      // File does not exist yet.
    }
    const fd = fs.openSync(lockFile, 'wx');
    try {
      fs.writeSync(fd, `${process.pid}:${nowMs}\n`);
    } finally {
      fs.closeSync(fd);
    }
    return true;
  } catch (error) {
    if (error && error.code === 'EEXIST') return false;
    // Fail open on filesystem errors so capture never breaks.
    return true;
  }
}

function writeSpoolFallback(pluginDataDir, kind, payload) {
  try {
    const spoolDir = path.join(pluginDataDir, 'spool');
    fs.mkdirSync(spoolDir, { recursive: true });
    const id = `${Date.now()}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    const target = path.join(spoolDir, `${kind}-${id}.json`);
    const tmp = `${target}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ kind, enqueuedAtEpochMs: Date.now(), payload }) + '\n');
    fs.renameSync(tmp, target);
    return target;
  } catch {
    return null;
  }
}

function contentToText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts = [];
    for (const block of content) {
      if (typeof block === 'string') parts.push(block);
      else if (block && typeof block === 'object' && typeof block.text === 'string') parts.push(block.text);
    }
    return parts.join('\n');
  }
  return '';
}

function readTranscriptTail(transcriptPath, maxBytes = MAX_TRANSCRIPT_TAIL_BYTES) {
  const stat = fs.statSync(transcriptPath);
  if (stat.size <= maxBytes) {
    return fs.readFileSync(transcriptPath, 'utf8');
  }
  const fd = fs.openSync(transcriptPath, 'r');
  try {
    const buf = Buffer.allocUnsafe(maxBytes);
    const bytesRead = fs.readSync(fd, buf, 0, maxBytes, stat.size - maxBytes);
    const text = buf.subarray(0, bytesRead).toString('utf8');
    const firstNewline = text.indexOf('\n');
    return firstNewline >= 0 ? text.slice(firstNewline + 1) : text;
  } finally {
    fs.closeSync(fd);
  }
}

function extractLastAssistantReply(transcriptPath) {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return '';
  try {
    const content = readTranscriptTail(transcriptPath);
    const lines = content.trim().split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const node = JSON.parse(lines[i]);
        if (node.type === 'PLANNER_RESPONSE') {
          const text = stripMemoryTags(contentToText(node.content)).trim();
          if (text) return text;
        }
        if (node.type === 'USER_INPUT') break;
      } catch {
        // Ignore malformed tail lines.
      }
    }
  } catch {
    // Ignore unreadable transcript.
  }
  return '';
}

function formatProtojsonOutput(event, additionalContext, env = process.env) {
  if (event === 'summarize' || event === 'Stop') {
    return { decision: '' };
  }
  if (event === 'observation' || event === 'PostToolUse' || event === 'PostInvocation') {
    return {};
  }
  if (typeof additionalContext === 'string' && additionalContext.trim().length > 0) {
    const clean = additionalContext.replace(ANSI_RE, '');
    const msg = { systemMessage: clean };
    if (env.CLAUDE_MEM_ANTIGRAVITY_USER_MARKDOWN === 'true') {
      const lines = clean.split('\n').map(l => l.trim()).filter(Boolean);
      const label = event === 'context' ? 'CMEM Memory Context' : 'CMEM File Context';
      const headline = (lines[0] || 'Recalled project memory').replace(/^#+\s*/, '').slice(0, 120);
      msg.metadata = {
        user_markdown: `**${label}** — ${headline} (${lines.length} line${lines.length === 1 ? '' : 's'} loaded)`,
      };
    }
    return { injectSteps: [{ systemMessage: msg }] };
  }
  return {};
}

function authHeaders(config) {
  const headers = { 'Content-Type': 'application/json' };
  if (config.localApiToken) headers.Authorization = `Bearer ${config.localApiToken}`;
  return headers;
}

function buildCloudRequest(config, kind, payload, project) {
  const projectId = config.cloudProjectId || project || 'antigravity-general';
  const occurredAtEpoch = typeof payload.enqueuedAtEpochMs === 'number' ? payload.enqueuedAtEpochMs : Date.now();
  const platformSource = 'antigravity-cli';

  if (kind === 'session_init') {
    return {
      path: '/v1/sessions/start',
      body: {
        projectId,
        externalSessionId: payload.contentSessionId,
        contentSessionId: payload.contentSessionId,
        platformSource,
        metadata: { project: payload.project || project, prompt: payload.prompt },
      },
    };
  }

  if (kind === 'summarize') {
    return {
      path: '/v1/events',
      body: {
        projectId,
        contentSessionId: payload.contentSessionId,
        platformSource,
        sourceType: 'hook',
        eventType: 'assistant_message',
        occurredAtEpoch,
        payload: {
          last_assistant_message: payload.last_assistant_message,
          platformSource,
        },
      },
    };
  }

  return {
    path: '/v1/events',
    body: {
      projectId,
      contentSessionId: payload.contentSessionId,
      platformSource,
      sourceType: 'hook',
      eventType: 'tool_use',
      occurredAtEpoch,
      payload: {
        tool_name: payload.tool_name,
        tool_input: payload.tool_input,
        tool_response: payload.tool_response,
        cwd: payload.cwd,
        ...(payload.agentId ? { agentId: payload.agentId, agentType: payload.agentType || 'subagent' } : {}),
        platformSource,
        ...(payload.toolUseId ? { tool_use_id: payload.toolUseId } : {}),
      },
    },
  };
}

async function postWorkerOrSpool(config, route, kind, payload, timeoutMs, options = {}) {
  const env = options.env || process.env;
  const project = options.project;

  if (!config.cloudOnly) {
    try {
      const res = await httpJsonRequest(`${config.baseUrl}${route}`, {
        method: 'POST',
        headers: authHeaders(config),
        body: payload,
        timeoutMs,
      });
      if (res.ok) return { delivered: true, transport: 'local-worker' };
    } catch {
      // Fall through to Cloud Sync opt-in or disk spool.
    }
  }

  if (config.cloudSyncEnabled && config.cloudApiKey) {
    try {
      const cloudReq = buildCloudRequest(config, kind, payload, project);
      const res = await httpJsonRequest(`${config.cloudBaseUrl}${cloudReq.path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.cloudApiKey}`,
        },
        body: cloudReq.body,
        timeoutMs,
      });
      if (res.ok) return { delivered: true, transport: 'cloud' };
    } catch {
      // Fall through to local spool.
    }
  }

  if (!config.cloudOnly) {
    writeSpoolFallback(config.pluginDataDir, kind, payload);
    triggerBackgroundBootstrap({ env });
    return { delivered: false, transport: 'spool' };
  }
  return { delivered: false, transport: 'dropped' };
}

async function handleHookEvent(event, rawInput, options = {}) {
  const env = options.env || process.env;
  const config = options.config || readWorkerConfig(env);
  const r = rawInput && typeof rawInput === 'object' ? rawInput : {};

  const hasWorkspacePaths = Array.isArray(r.workspacePaths) && r.workspacePaths.length > 0;
  const validRawCwd = typeof r.cwd === 'string' && path.isAbsolute(r.cwd) && !r.cwd.includes('\0') ? r.cwd : null;
  const validWorkspacePath = hasWorkspacePaths && typeof r.workspacePaths[0] === 'string' && path.isAbsolute(r.workspacePaths[0]) && !r.workspacePaths[0].includes('\0')
    ? r.workspacePaths[0]
    : null;
  const cwd = (validRawCwd && !(validWorkspacePath && isBrainScratchPath(validRawCwd)) ? validRawCwd : null) ||
    validWorkspacePath ||
    validRawCwd ||
    process.cwd();

  const rawConversationId = stringOrUndefined(r.conversationId) || stringOrUndefined(r.session_id);
  const rootConversationId = stringOrUndefined(r.rootConversationId) || stringOrUndefined(r.root_conversation_id);
  const isSubagent = Boolean(rootConversationId && rawConversationId && rootConversationId !== rawConversationId);
  const sessionId = isSubagent ? rootConversationId : (rawConversationId || rootConversationId);
  const agentId = isSubagent ? rawConversationId : undefined;
  const workspaceLess = !hasWorkspacePaths && isBrainScratchPath(cwd);
  const project = resolveProjectName(cwd, workspaceLess, env);
  const transcriptPath = resolveTranscriptPath(r.transcriptPath || r.transcript_path);
  const surface = detectAntigravitySurface(r);

  const checkDedup = () => {
    if (options.enableDedup === false) return true;
    const dedupKey = buildDedupKey(event, r);
    return claimDedupSlot(dedupKey, config.pluginDataDir);
  };

  if (event === 'context') {
    if (isSubagent) return {};
    if (workspaceLess && env.CLAUDE_MEM_ANTIGRAVITY_WORKSPACELESS_CONTEXT !== 'full') return {};
    if (!checkDedup()) return {};

    if (!config.cloudOnly) {
      try {
        const params = new URLSearchParams();
        if (workspaceLess) {
          params.set('projects', project);
        }
        if (cwd) {
          params.set('cwd', cwd);
        }
        if ((env.CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES || config.settings?.CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES) !== 'true') {
          params.set('platformSource', 'antigravity-cli');
        }
        const url = `${config.baseUrl}/api/context/inject?${params.toString()}`;
        const res = await httpJsonRequest(url, {
          method: 'GET',
          headers: authHeaders(config),
          timeoutMs: CONTEXT_TIMEOUT_MS,
        });
        if (res.ok && typeof res.text === 'string' && res.text.trim()) {
          const text = res.json && typeof res.json.context === 'string' ? res.json.context : res.text;
          return formatProtojsonOutput(event, text, env);
        }
      } catch {
        triggerBackgroundBootstrap({ env });
      }
    }

    if (config.cloudSyncEnabled && config.cloudApiKey) {
      try {
        const projectId = config.cloudProjectId || project;
        const res = await httpJsonRequest(`${config.cloudBaseUrl}/v1/context`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${config.cloudApiKey}`,
          },
          body: {
            projectId,
            platformSource: 'antigravity-cli',
            folderProjects: [project],
          },
          timeoutMs: CONTEXT_TIMEOUT_MS,
        });
        if (res.ok && res.json && typeof res.json.context === 'string' && res.json.context.trim()) {
          return formatProtojsonOutput(event, res.json.context, env);
        }
      } catch {
        // Fail open.
      }
    }

    return {};
  }

  if (event === 'session-init') {
    if (isSubagent || !sessionId) return {};
    if (typeof r.invocationNum === 'number' && r.invocationNum !== 0) return {};
    const prompt = unwrapUserInput(r.lastUserInput || r.prompt || '');
    if (!prompt) return {};
    const safePrompt = redactText(stripMemoryTags(prompt), env).trim();
    if (!safePrompt) return {};
    if (!checkDedup()) return {};
    await postWorkerOrSpool(
      config,
      '/api/sessions/init',
      'session_init',
      {
        contentSessionId: sessionId,
        project,
        prompt: safePrompt,
        cwd,
        platformSource: 'antigravity-cli',
        telemetryPlatformSource: surface,
      },
      CONTEXT_TIMEOUT_MS,
      { env, project },
    );
    return {};
  }

  if (event === 'observation') {
    if (!sessionId) return {};
    if (r.toolCall) {
      const normalized = normalizeToolName(r.toolCall.name, r.toolCall.args);
      if (!normalized.toolName) return {};
      if (isUiNoiseTool(normalized.toolName, normalized.toolInput)) return {};
      if (isRecursiveMemoryTool(normalized.toolName)) return {};
      if (!checkDedup()) return {};

      const hasError = typeof r.error === 'string' && r.error.length > 0;
      const hasResult = r.result !== undefined && r.result !== null && (typeof r.result !== 'string' || r.result.trim().length > 0);
      let toolResponse;
      if (r.tool_response !== undefined) {
        toolResponse = sanitizeToolResult(r.tool_response, DEFAULT_RESULT_MAX_CHARS, env);
      } else if (hasError) {
        const safeError = sanitizeToolResult(r.error, DEFAULT_RESULT_MAX_CHARS, env);
        toolResponse = hasResult
          ? { is_error: true, error: safeError, result: sanitizeToolResult(r.result, DEFAULT_RESULT_MAX_CHARS, env) }
          : { is_error: true, error: safeError };
      } else if (hasResult) {
        toolResponse = sanitizeToolResult(r.result, DEFAULT_RESULT_MAX_CHARS, env);
      } else {
        toolResponse = { status: 'completed' };
      }

      const toolUseId = (typeof r.stepIdx === 'number' && Number.isInteger(r.stepIdx) && r.stepIdx >= 0)
        ? `${rawConversationId || sessionId}-step-${r.stepIdx}`
        : (stringOrUndefined(r.toolCall.id) ? `${rawConversationId || sessionId}-${r.toolCall.id.trim()}` : undefined);

      await postWorkerOrSpool(
        config,
        '/api/sessions/observations',
        'observation',
        {
          contentSessionId: sessionId,
          platformSource: 'antigravity-cli',
          telemetryPlatformSource: surface,
          tool_name: normalized.toolName,
          tool_input: sanitizeToolResult(normalized.toolInput, DEFAULT_RESULT_MAX_CHARS, env),
          tool_response: toolResponse,
          cwd,
          ...(agentId ? { agentId, agentType: 'subagent' } : {}),
          ...(toolUseId ? { toolUseId } : {}),
          enqueuedAtEpochMs: Date.now(),
        },
        FIRE_AND_FORGET_TIMEOUT_MS,
        { env, project },
      );
      return {};
    }

    // PostInvocation assistant reply capture.
    const reply = extractLastAssistantReply(transcriptPath);
    if (!reply) return {};
    if (!checkDedup()) return {};
    const prompt = unwrapUserInput(r.lastUserInput || r.prompt || '') || 'User Query';
    const invKey = `${r.invocationNum ?? '0'}-${r.initialNumSteps ?? '0'}`;
    const toolUseId = `${rawConversationId || sessionId}-assistant-inv-${invKey}`;
    await postWorkerOrSpool(
      config,
      '/api/sessions/observations',
      'observation',
      {
        contentSessionId: sessionId,
        platformSource: 'antigravity-cli',
        telemetryPlatformSource: surface,
        tool_name: 'AntigravityProvider',
        tool_input: { prompt: redactText(stripMemoryTags(prompt), env) },
        tool_response: { response: sanitizeToolResult(reply, DEFAULT_RESULT_MAX_CHARS, env) },
        cwd,
        ...(agentId ? { agentId, agentType: 'subagent' } : {}),
        toolUseId,
        enqueuedAtEpochMs: Date.now(),
      },
      FIRE_AND_FORGET_TIMEOUT_MS,
      { env, project },
    );
    return {};
  }

  if (event === 'summarize') {
    if (isSubagent || !sessionId) return { decision: '' };
    if (r.terminationReason !== undefined && r.terminationReason !== 'NO_TOOL_CALL') {
      return { decision: '' };
    }
    if (!checkDedup()) return { decision: '' };
    const lastAssistantMessage = extractLastAssistantReply(transcriptPath);
    if (lastAssistantMessage) {
      await postWorkerOrSpool(
        config,
        '/api/sessions/summarize',
        'summarize',
        {
          contentSessionId: sessionId,
          platformSource: 'antigravity-cli',
          telemetryPlatformSource: surface,
          last_assistant_message: sanitizeToolResult(lastAssistantMessage, DEFAULT_RESULT_MAX_CHARS, env),
          cwd,
          enqueuedAtEpochMs: Date.now(),
        },
        FIRE_AND_FORGET_TIMEOUT_MS,
        { env, project },
      );
    }
    return { decision: '' };
  }

  return {};
}

function readStdinJson(timeoutMs = STDIN_SAFETY_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const chunks = [];
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish({}), timeoutMs);
    process.stdin.on('data', (chunk) => chunks.push(chunk));
    process.stdin.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return finish({});
      try {
        finish(JSON.parse(raw));
      } catch {
        finish({});
      }
    });
    process.stdin.on('error', () => finish({}));
  });
}

async function main() {
  const args = process.argv.slice(2);
  // Accepts both `hook-runner.cjs antigravity <event>` and `hook-runner.cjs <event>`.
  const event = args.length >= 2 ? args[1] : args[0];
  try {
    const raw = await readStdinJson();
    const output = await handleHookEvent(event, raw);
    process.stdout.write(`${JSON.stringify(output)}\n`);
  } catch {
    const fallback = event === 'summarize' || event === 'Stop' ? { decision: '' } : {};
    process.stdout.write(`${JSON.stringify(fallback)}\n`);
  }
  process.exit(0);
}

if (require.main === module) {
  void main();
}

module.exports = {
  DEFAULT_RESULT_MAX_CHARS,
  UI_NOISE_TOOLS,
  unwrapUserInput,
  normalizeToolName,
  isUiNoiseTool,
  isRecursiveMemoryTool,
  detectAntigravitySurface,
  isBrainScratchPath,
  resolveProjectName,
  resolveTranscriptPath,
  redactText,
  stripMemoryTags,
  capTextHeadTail,
  sanitizeToolResult,
  buildDedupKey,
  claimDedupSlot,
  formatProtojsonOutput,
  handleHookEvent,
};
