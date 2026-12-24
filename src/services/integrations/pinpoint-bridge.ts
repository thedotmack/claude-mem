import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { redactSensitive, type RedactionConfig, type RedactionPattern } from '../../utils/redaction.js';
import { logger } from '../../utils/logger.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import type { DatabaseManager } from '../worker/DatabaseManager.js';
import { saveMemory } from '../memory/save-memory.js';

export const PINPOINT_BRIDGE_DEFAULT_MAX_CHARS = 1500;
export const PINPOINT_TRACE_INSPECT_MAX_CHARS = 6000;
export const PINPOINT_TRACES_REL_PATH = join('.pinpoint', 'traces.jsonl');
const PINPOINT_MAX_TRACES_FILE_BYTES = 2 * 1024 * 1024;

export interface PinpointGitDiffContext {
  filesChanged?: string[];
  changedSymbols?: string[];
  changedHunks?: Record<string, Array<{ startLine: number; endLine: number }>>;
}

export interface PinpointBridgeConfig {
  enabled: boolean;
  skipObserver: boolean;
  maxChars: number;
}

export interface PinpointBridgeSettingsInput {
  CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED?: string;
  CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER?: string;
  CLAUDE_MEM_PINPOINT_BRIDGE_MAX_CHARS?: string;
}

export interface PinpointRedactionResult {
  text: string;
  redactedCount: number;
  counts: Record<string, number>;
  truncated: boolean;
}

export interface PinpointTraceSpan {
  name: string;
  file?: string;
  line?: number;
  durationMs?: number;
  status?: string | number;
  ok?: boolean;
  error?: string;
  caller?: string;
  callee?: string;
  args?: unknown;
  output?: unknown;
}

export interface PinpointTraceRecord {
  traceId?: string;
  endpoint?: string;
  entryPoint?: string;
  status?: string | number;
  ok?: boolean;
  error?: string;
  durationMs?: number;
  /** Epoch milliseconds when this trace started (parsed from `wall`, `timestamp`, `startedAt`, `startTime`, `ts`, `createdAt`, or `timestampMs`). */
  timestampMs?: number;
  files?: string[];
  spans?: PinpointTraceSpan[];
  callPath?: string[];
  rawSummary?: string;
}

export interface PinpointBridgeDistillOptions {
  project?: string;
  scenarioId?: string;
  maxChars?: number;
  filesChanged?: string[];
  gitDiff?: PinpointGitDiffContext;
  enabled?: boolean;
  env?: NodeJS.ProcessEnv;
  settings?: PinpointBridgeSettingsInput;
}

export interface PinpointBridgeDistillation {
  enabled: boolean;
  skippedReason?: string;
  title: string;
  text: string;
  charCount: number;
  beforeStatus: string;
  afterStatus: string;
  callPath: string[];
  diffSummary: string;
  filesChanged: string[];
  redactedCount: number;
  redactionCounts: Record<string, number>;
  truncated: boolean;
}

const SENSITIVE_QUERY_KEYS =
  '(?:token|access_token|refresh_token|id_token|api_key|apikey|secret|client_secret|password|passwd|auth|session|session_id|sid|sig|signature|key|code)';

const PINPOINT_BRIDGE_PATTERNS: RedactionPattern[] = [
  // Cookie / Set-Cookie headers can carry semicolon-delimited attributes/cookies on one line.
  // Disallow leading whitespace or `[` so already-redacted headers (`Set-Cookie: <redacted...>`)
  // and JSON arrays (`"set-cookie": [...]`, handled by redactCookieArrays) are never double-counted.
  {
    name: 'pinpoint_cookie_header',
    regex: /(?<=(?:\\{0,3}["'])?\b(?:set-)?cookie\b(?:\\{0,3}["'])?[ \t]{0,8}[:=][ \t]{0,8}(?:\\{0,3}["'])?)(?!\s*<redacted\b)(?![ \t\[\n\r])[^\\\n\r"'`<>]+/gi,
  },
  // Sensitive HTTP headers (Authorization, X-API-Key, X-Webhook-Secret, X-Auth-Token).
  {
    name: 'pinpoint_http_header',
    regex: /(?<=(?:\\{0,3}["'])?\b(?:authorization|x-api-key|x-webhook-secret|x-auth-token)\b(?:\\{0,3}["'])?[ \t]{0,8}[:=][ \t]{0,8}(?:\\{0,3}["'])?)(?!\s*<redacted\b)(?![ \t\n\r])(?:(?:bearer|basic)[ \t]+)?[^\\\s\n\r"'`<,;{}]+/gi,
  },
  // Standalone Bearer tokens (raw space or %20-encoded space).
  {
    name: 'pinpoint_bearer_token',
    regex: /(?<=\bbearer(?:\s+|%20))(?!\s*<redacted\b)[A-Za-z0-9._~+/=-]{4,}/gi,
  },
  // JWTs (header.payload.signature or header.payload).
  {
    name: 'pinpoint_jwt',
    regex: /\beyJ[A-Za-z0-9_-]{3,}\.[A-Za-z0-9_-]{3,}(?:\.[A-Za-z0-9_-]{2,})?(?!\w)/g,
  },
  // Prefixed keys including shorter synthetic fixtures and keys concatenated after word chars
  // (without false-positiving on lowercase kebab-case words like `task-runner`).
  {
    name: 'pinpoint_prefixed_key',
    regex: new RegExp(
      [
        String.raw`(?:\b|(?<=_))sk-[A-Za-z0-9_-]{4,}(?!\w)`,
        String.raw`sk-(?=[A-Za-z0-9_-]{8,})(?=[A-Za-z0-9_-]*(?:[A-Z]|\d))[A-Za-z0-9_-]+(?!\w)`,
        String.raw`(?:\b|(?<=_))(?:pk_(?:(?:live|test)_)?|tok_)[A-Za-z0-9_-]{4,}(?!\w)`,
        String.raw`(?:pk_(?:live|test)_|tok_)(?=[A-Za-z0-9_-]{8,})(?=[A-Za-z0-9_-]*(?:[A-Z]|\d))[A-Za-z0-9_-]+(?!\w)`,
        String.raw`(?:whsec_|gh[oprsu]_|AIza|xox[baprs]-)[A-Za-z0-9_-]{4,}(?!\w)`,
      ].join('|'),
      'g',
    ),
  },
  // Raw, URL-encoded, and mixed query parameters (?token=..., ?token%3D..., %3Ftoken%3D..., %26api_key=...).
  {
    name: 'pinpoint_query_param',
    regex: new RegExp(
      `(?<=(?:\\?|&|%3[Ff]|%26)${SENSITIVE_QUERY_KEYS}(?:=|%3[Dd]))(?!\\s*<redacted\\b)(?:(?!%26|&|\\s|["'<>#]).)+`,
      'gi',
    ),
  },
  // Email PII (raw or %40-encoded).
  {
    name: 'pinpoint_email',
    regex: /\b[A-Za-z0-9._%+-]+(?:@|%40)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  },
];

const COOKIE_ARRAY_PATTERN = /((?:\\{0,3}["'])?\b(?:set-)?cookie\b(?:\\{0,3}["'])?\s*[:=]\s*\[)((?:[^\]"']|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')+)(\])/gi;
const COOKIE_ARRAY_ELEMENT_PATTERN = /(?<![\\])(["'])((?:\\.|(?!\1)[^\\\r\n])*)\1/g;

const EXACT_REDACTED_MARKER_RE = /^<redacted\b[^>]*\/>$/;

function redactCookieArrays(input: string, counts: Record<string, number>): string {
  return input.replace(COOKIE_ARRAY_PATTERN, (_full, prefix: string, items: string, suffix: string) => {
    const scrubbedItems = items.replace(COOKIE_ARRAY_ELEMENT_PATTERN, (elemMatch, quote: string, value: string) => {
      if (EXACT_REDACTED_MARKER_RE.test(value.trim())) {
        return elemMatch;
      }
      counts['pinpoint_cookie_header'] = (counts['pinpoint_cookie_header'] ?? 0) + 1;
      return `${quote}<redacted type='pinpoint_cookie_header'/>${quote}`;
    });
    return `${prefix}${scrubbedItems}${suffix}`;
  });
}

export function resolvePinpointBridgeConfig(
  env: NodeJS.ProcessEnv = process.env,
  settings?: PinpointBridgeSettingsInput,
): PinpointBridgeConfig {
  const defaults = SettingsDefaultsManager.getAllDefaults();
  const enabledRaw = env.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED
    ?? settings?.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED
    ?? defaults.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED;
  const skipRaw = env.CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER
    ?? settings?.CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER
    ?? defaults.CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER;
  const maxCharsRaw = env.CLAUDE_MEM_PINPOINT_BRIDGE_MAX_CHARS
    ?? settings?.CLAUDE_MEM_PINPOINT_BRIDGE_MAX_CHARS
    ?? defaults.CLAUDE_MEM_PINPOINT_BRIDGE_MAX_CHARS;

  const parsedMax = Number.parseInt(String(maxCharsRaw ?? ''), 10);
  const maxChars = Number.isFinite(parsedMax) && parsedMax > 0
    ? parsedMax
    : PINPOINT_BRIDGE_DEFAULT_MAX_CHARS;

  return {
    enabled: enabledRaw === 'true',
    skipObserver: skipRaw === 'true',
    maxChars,
  };
}

export function isPinpointBridgeEnabled(
  env: NodeJS.ProcessEnv = process.env,
  settings?: PinpointBridgeSettingsInput,
): boolean {
  return resolvePinpointBridgeConfig(env, settings).enabled;
}

/**
 * Single-source opt-in check for whether observer skipping is requested for `repoDir`.
 * Uses `resolvePinpointBridgeConfig` so `env` and `settings.json` follow one resolver.
 * Callers must still save trace memory via `capturePinpointTraceMemory` before skipping
 * observer capture so a session never loses memory when traces are missing or invalid.
 */
export function shouldSkipObserverForPinpointBridge(
  env: NodeJS.ProcessEnv = process.env,
  repoDir?: string,
  settings?: PinpointBridgeSettingsInput,
): boolean {
  const config = resolvePinpointBridgeConfig(env, settings);
  if (!config.enabled || !config.skipObserver) {
    return false;
  }
  if (!repoDir || repoDir.trim() === '') {
    return false;
  }
  try {
    return existsSync(join(repoDir, PINPOINT_TRACES_REL_PATH));
  } catch {
    return false;
  }
}

/**
 * Composes core `redactSensitive` (all built-in + generic patterns enabled)
 * with deterministic Pinpoint bridge patterns (headers, Bearer, JWTs, prefixed
 * keys, raw & URL-encoded query params, and emails).
 */
export function redactSensitiveContent(
  input: string,
  extraConfig?: Partial<RedactionConfig>,
): { redacted: string; counts: Record<string, number>; totalCount: number } {
  if (!input) {
    return { redacted: '', counts: {}, totalCount: 0 };
  }

  const counts: Record<string, number> = {};
  const arraysScrubbed = redactCookieArrays(input, counts);

  const baseResult = redactSensitive(arraysScrubbed, {
    enabled: true,
    genericEnabled: true,
    ...extraConfig,
  });

  for (const [k, v] of Object.entries(baseResult.counts)) {
    counts[k] = (counts[k] ?? 0) + v;
  }
  let working = redactCookieArrays(baseResult.redacted, counts);

  for (const pattern of PINPOINT_BRIDGE_PATTERNS) {
    pattern.regex.lastIndex = 0;
    working = working.replace(pattern.regex, () => {
      counts[pattern.name] = (counts[pattern.name] ?? 0) + 1;
      return `<redacted type='${pattern.name}'/>`;
    });
  }

  const totalCount = Object.values(counts).reduce((sum, n) => sum + n, 0);
  return { redacted: working, counts, totalCount };
}

function dropTrailingLoneHighSurrogate(text: string): string {
  if (text.length === 0) return text;
  const code = text.charCodeAt(text.length - 1);
  if (code >= 0xd800 && code <= 0xdbff) {
    return text.slice(0, -1);
  }
  return text;
}

/**
 * Scrubs ALL secrets/PII FIRST, then enforces the hard character cap.
 * Never cuts in the middle of a `<redacted .../>` marker if avoidable.
 */
export function scrubAndTruncate(
  input: string,
  maxChars: number = PINPOINT_BRIDGE_DEFAULT_MAX_CHARS,
  extraConfig?: Partial<RedactionConfig>,
): PinpointRedactionResult {
  const limit = Number.isFinite(maxChars) && maxChars > 0
    ? Math.floor(maxChars)
    : PINPOINT_BRIDGE_DEFAULT_MAX_CHARS;

  const { redacted, counts, totalCount } = redactSensitiveContent(input, extraConfig);
  if (redacted.length <= limit) {
    return {
      text: redacted,
      redactedCount: totalCount,
      counts,
      truncated: false,
    };
  }

  if (limit <= 3) {
    return {
      text: dropTrailingLoneHighSurrogate(redacted.slice(0, limit)),
      redactedCount: totalCount,
      counts,
      truncated: true,
    };
  }

  let cut = dropTrailingLoneHighSurrogate(redacted.slice(0, limit - 3));
  const lastLt = cut.lastIndexOf('<');
  if (lastLt !== -1 && cut.indexOf('>', lastLt) === -1) {
    const tail = cut.slice(lastLt);
    if ('<redacted '.startsWith(tail) || tail.startsWith('<redacted')) {
      cut = cut.slice(0, lastLt);
    }
  }
  cut = dropTrailingLoneHighSurrogate(cut.trimEnd());

  return {
    text: `${cut}...`,
    redactedCount: totalCount,
    counts,
    truncated: true,
  };
}

const TRACE_PRIORITY_LINE_RE =
  /^\s*(?:threw|slowest|io):|\b(?:threw:|slowest:|io:)|\bpinpoint:\s|\b(?:Before|After)\s*\(#\d+/i;

function safeSliceNoBrokenRedactedTag(text: string, maxLen: number): string {
  if (maxLen <= 0) return '';
  if (text.length <= maxLen) return dropTrailingLoneHighSurrogate(text);
  let cut = dropTrailingLoneHighSurrogate(text.slice(0, maxLen));
  const lastLt = cut.lastIndexOf('<');
  if (lastLt !== -1 && cut.indexOf('>', lastLt) === -1) {
    const tail = cut.slice(lastLt);
    if ('<redacted '.startsWith(tail) || tail.startsWith('<redacted')) {
      cut = cut.slice(0, lastLt).trimEnd();
    }
  }
  return dropTrailingLoneHighSurrogate(cut);
}

/**
 * Scrubs ALL secrets/PII FIRST, then caps Pinpoint trace inspection output to `maxChars`
 * (default 6000 chars ~= 1500 tokens), keeping summary and `threw:`/`slowest:`/`io:` lines,
 * cutting at line boundaries without breaking `<redacted .../>` markers, and appending a narrowing hint.
 */
export function capTraceInspectionOutput(
  input: string,
  maxChars: number = PINPOINT_TRACE_INSPECT_MAX_CHARS,
  extraConfig?: Partial<RedactionConfig>,
): PinpointRedactionResult {
  const limit = Number.isFinite(maxChars) && maxChars > 0
    ? Math.floor(maxChars)
    : PINPOINT_TRACE_INSPECT_MAX_CHARS;

  const { redacted, counts, totalCount } = redactSensitiveContent(input, extraConfig);
  if (redacted.length <= limit) {
    return {
      text: redacted,
      redactedCount: totalCount,
      counts,
      truncated: false,
    };
  }

  const approxTokens = Math.max(1, Math.round(limit / 4));
  const fullHint = `\n...[truncated to <= ${limit} chars (~${approxTokens} tokens); narrow with --under <n> or --fn <name>]`;
  const hint = fullHint.length < limit
    ? fullHint
    : limit > 16
      ? '\n...[truncated]'
      : '';
  const contentBudget = Math.max(0, limit - hint.length);
  if (contentBudget === 0) {
    return {
      text: safeSliceNoBrokenRedactedTag(redacted, limit),
      redactedCount: totalCount,
      counts,
      truncated: true,
    };
  }

  const lines = redacted.split(/\r?\n/);
  const priorityIndices: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const isSummary = i === 0 && line.trim().length > 0;
    if (isSummary || TRACE_PRIORITY_LINE_RE.test(line)) {
      priorityIndices.push(i);
    }
  }

  const lateReserveMax = Math.floor(contentBudget * 0.35);
  const latePriority: Array<{ idx: number; line: string }> = [];
  let lateChars = 0;

  for (let k = priorityIndices.length - 1; k >= 0; k--) {
    const idx = priorityIndices[k]!;
    if (idx === 0) continue;
    const line = lines[idx]!;
    const safeLine = line.length <= lateReserveMax
      ? line
      : `${safeSliceNoBrokenRedactedTag(line, Math.max(0, lateReserveMax - 3))}...`;
    const cost = safeLine.length + (latePriority.length > 0 ? 1 : 0);
    if (lateChars + cost <= lateReserveMax && safeLine.length > 0) {
      latePriority.unshift({ idx, line: safeLine });
      lateChars += cost;
    }
  }

  const topBudget = Math.max(0, contentBudget - (lateChars > 0 ? lateChars + 5 : 0));
  const topLines: string[] = [];
  let usedTop = 0;
  let lastTopIdx = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const addLen = line.length + (topLines.length > 0 ? 1 : 0);
    if (usedTop + addLen <= topBudget) {
      topLines.push(line);
      usedTop += addLen;
      lastTopIdx = i;
    } else {
      break;
    }
  }

  if (topLines.length === 0 && lines.length > 0) {
    const clipped = safeSliceNoBrokenRedactedTag(lines[0]!, topBudget);
    if (clipped.length > 0) {
      topLines.push(clipped);
      lastTopIdx = 0;
    }
  }

  const trailingPriority = latePriority.filter(p => p.idx > lastTopIdx);
  const sections: string[] = [];
  if (topLines.length > 0) sections.push(topLines.join('\n'));
  if (trailingPriority.length > 0) {
    if (sections.length > 0) sections.push('...');
    sections.push(trailingPriority.map(p => p.line).join('\n'));
  }

  let body = sections.join('\n');
  if (body.length > contentBudget) {
    body = safeSliceNoBrokenRedactedTag(body, contentBudget);
  }

  let resultText = `${body}${hint}`;
  if (resultText.length > limit) {
    resultText = safeSliceNoBrokenRedactedTag(resultText, limit);
  }

  return {
    text: resultText,
    redactedCount: totalCount,
    counts,
    truncated: true,
  };
}

function sanitizeSpans(rawSpans: unknown): PinpointTraceSpan[] | undefined {
  if (!Array.isArray(rawSpans)) return undefined;
  const valid: PinpointTraceSpan[] = [];
  for (const item of rawSpans) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.name !== 'string' || !obj.name.trim()) continue;
    valid.push(obj as unknown as PinpointTraceSpan);
  }
  return valid;
}

function parseTraceTimestampMs(obj: Record<string, unknown>): number | undefined {
  for (const key of ['timestampMs', 'wall', 'timestamp', 'startedAt', 'startTime', 'ts', 'createdAt']) {
    const raw = obj[key];
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      return raw < 1_000_000_000_000 ? Math.trunc(raw * 1000) : Math.trunc(raw);
    }
    if (typeof raw === 'string' && raw.trim()) {
      const trimmed = raw.trim();
      const asNum = Number(trimmed);
      if (Number.isFinite(asNum) && asNum > 0) {
        return asNum < 1_000_000_000_000 ? Math.trunc(asNum * 1000) : Math.trunc(asNum);
      }
      const parsed = Date.parse(trimmed);
      if (Number.isFinite(parsed) && parsed > 0) {
        return Math.trunc(parsed);
      }
    }
  }
  return undefined;
}

function sanitizeTraceRecord(raw: unknown): PinpointTraceRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const spans = sanitizeSpans(obj.spans);
  const files = Array.isArray(obj.files)
    ? obj.files.filter((f): f is string => typeof f === 'string')
    : undefined;
  const callPath = Array.isArray(obj.callPath)
    ? obj.callPath.filter((h): h is string => typeof h === 'string')
    : undefined;
  const timestampMs = parseTraceTimestampMs(obj);
  return {
    ...(typeof obj.traceId === 'string' ? { traceId: obj.traceId } : {}),
    ...(typeof obj.endpoint === 'string' ? { endpoint: obj.endpoint } : {}),
    ...(typeof obj.entryPoint === 'string' ? { entryPoint: obj.entryPoint } : {}),
    ...(typeof obj.status === 'string' || typeof obj.status === 'number' ? { status: obj.status } : {}),
    ...(typeof obj.ok === 'boolean' ? { ok: obj.ok } : {}),
    ...(typeof obj.error === 'string' ? { error: obj.error } : {}),
    ...(typeof obj.durationMs === 'number' && Number.isFinite(obj.durationMs) ? { durationMs: obj.durationMs } : {}),
    ...(timestampMs !== undefined ? { timestampMs } : {}),
    ...(files ? { files } : {}),
    ...(spans ? { spans } : {}),
    ...(callPath ? { callPath } : {}),
    ...(typeof obj.rawSummary === 'string' ? { rawSummary: obj.rawSummary } : {}),
  };
}

export function parsePinpointTracesJsonl(jsonlText: string): PinpointTraceRecord[] {
  const records: PinpointTraceRecord[] = [];
  for (const rawLine of jsonlText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const sanitized = sanitizeTraceRecord(parsed);
      if (sanitized) {
        records.push(sanitized);
      }
    } catch {
      // Ignore malformed lines cleanly
    }
  }
  return records;
}

function validSpansOf(trace: PinpointTraceRecord | null | undefined): PinpointTraceSpan[] {
  return sanitizeSpans(trace?.spans) ?? [];
}

function normalizeStatus(trace: PinpointTraceRecord | null | undefined, fallback: string): string {
  if (!trace) return fallback;
  if (typeof trace.status === 'number') return String(trace.status);
  if (typeof trace.status === 'string' && trace.status.trim()) return trace.status.trim();
  if (trace.ok === true) return 'pass';
  if (trace.ok === false || (typeof trace.error === 'string' && trace.error.trim())) return 'fail';
  const failedSpan = validSpansOf(trace).find(s => s.ok === false || Boolean(s.error));
  if (failedSpan) return 'fail';
  if (validSpansOf(trace).length > 0) return 'pass';
  return fallback;
}

function extractCallPath(trace: PinpointTraceRecord | null | undefined): string[] {
  if (!trace) return [];
  const raw: string[] = [];
  const pushUnique = (value: string | undefined) => {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    if (!trimmed) return;
    if (raw[raw.length - 1] !== trimmed) raw.push(trimmed);
  };
  if (trace.endpoint) pushUnique(trace.endpoint);
  if (trace.entryPoint) pushUnique(trace.entryPoint);
  for (const hop of trace.callPath ?? []) pushUnique(hop);
  for (const span of validSpansOf(trace)) {
    if (span.caller) pushUnique(span.caller);
    pushUnique(span.name);
    if (span.callee) pushUnique(span.callee);
  }
  return raw;
}

function extractFiles(trace: PinpointTraceRecord | null | undefined): string[] {
  if (!trace) return [];
  const files = new Set<string>();
  for (const f of trace.files ?? []) {
    if (typeof f === 'string' && f.trim()) files.add(f.trim());
  }
  for (const span of validSpansOf(trace)) {
    if (typeof span.file === 'string' && span.file.trim()) files.add(span.file.trim());
  }
  return [...files];
}

function scrubLabel(value: string, counts: Record<string, number>): string {
  const res = redactSensitiveContent(value);
  for (const [k, v] of Object.entries(res.counts)) {
    counts[k] = (counts[k] ?? 0) + v;
  }
  return res.redacted;
}

const OUTER_WRAPPER_SPAN_NAMES = new Set([
  '_throwIfCancelled',
  'CancelledError',
  'invoke',
  'handleRequest',
  'dispatch',
  'run',
]);

function stripDiffRootPrefix(filePath: string): string {
  return filePath
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^(?:packages|src)\//, '');
}

function diffPathsMatch(diffPath: string, spanFile?: string): boolean {
  if (!spanFile) return false;
  const g = diffPath.replace(/\\/g, '/').replace(/^\.\//, '');
  const s = spanFile.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!g || !s) return false;
  if (g === s) return true;
  if (g.endsWith(`/${s}`)) return true;
  return stripDiffRootPrefix(g) === stripDiffRootPrefix(s);
}

function isNoiseOrTelemetrySpan(name: string, file?: string): boolean {
  if (name === 'startup' || name === '<anon>' || name === 'anon') return true;
  if (file && /(?:^|\/)(?:telemetry|logging|logService)(?:\/|\.|$)/i.test(file)) return true;
  return false;
}

function isOuterWrapperSpan(span: PinpointTraceSpan): boolean {
  if (OUTER_WRAPPER_SPAN_NAMES.has(span.name)) return true;
  if (span.error && /\bCancelledError\b/i.test(span.error) && /agent/i.test(span.file ?? '')) {
    return true;
  }
  return false;
}

interface RankedSpanResult {
  callPath: string[];
  topDiffSpanName: string | null;
  diffMatchedHasError: boolean;
  outerWrapperDemoted: boolean;
}

function rankCallPathWithGitDiff(
  beforeObj: PinpointTraceRecord | null,
  afterObj: PinpointTraceRecord | null,
  options: PinpointBridgeDistillOptions,
): RankedSpanResult | null {
  const gitDiff = options.gitDiff;
  const diffFiles = Array.from(
    new Set([
      ...(gitDiff?.filesChanged ?? []),
      ...(options.filesChanged ?? []),
    ].map(f => f.trim()).filter(Boolean)),
  );
  const changedSymbols = new Set((gitDiff?.changedSymbols ?? []).map(s => s.trim()).filter(Boolean));
  const changedHunks = gitDiff?.changedHunks ?? {};

  if (diffFiles.length === 0 && changedSymbols.size === 0) {
    return null;
  }

  interface MergedSpan {
    order: number;
    name: string;
    file?: string;
    line?: number;
    caller?: string;
    callee?: string;
    hasError: boolean;
    isOuterWrapper: boolean;
    isNoise: boolean;
    isDiffMatched: boolean;
    isStrongDiffMatch: boolean;
    score: number;
  }

  const merged = new Map<string, MergedSpan>();
  let nextOrder = 0;

  const ingestTrace = (trace: PinpointTraceRecord | null) => {
    for (const s of validSpansOf(trace)) {
      const key = `${s.file ?? ''}:${s.name}`;
      const existing = merged.get(key);
      const hasErr = s.ok === false || Boolean(s.error);
      if (existing) {
        if (!existing.file && s.file) existing.file = s.file;
        if (existing.line === undefined && s.line !== undefined) existing.line = s.line;
        if (!existing.caller && s.caller) existing.caller = s.caller;
        if (!existing.callee && s.callee) existing.callee = s.callee;
        if (hasErr) existing.hasError = true;
        if (isOuterWrapperSpan(s)) existing.isOuterWrapper = true;
      } else {
        merged.set(key, {
          order: nextOrder++,
          name: s.name,
          file: s.file,
          line: s.line,
          caller: s.caller,
          callee: s.callee,
          hasError: hasErr,
          isOuterWrapper: isOuterWrapperSpan(s),
          isNoise: isNoiseOrTelemetrySpan(s.name, s.file),
          isDiffMatched: false,
          isStrongDiffMatch: false,
          score: 0,
        });
      }
    }
  };

  ingestTrace(afterObj);
  ingestTrace(beforeObj);

  const spans = [...merged.values()];
  if (spans.length === 0) return null;

  for (const span of spans) {
    const matchingFiles = diffFiles.filter(df => diffPathsMatch(df, span.file));
    const symbolOnlyMatch = !span.file && changedSymbols.has(span.name);
    if (matchingFiles.length === 0 && !symbolOnlyMatch) continue;

    let strong = changedSymbols.has(span.name);
    if (!strong && span.line !== undefined) {
      for (const df of matchingFiles) {
        const hunks = changedHunks[df]
          ?? Object.entries(changedHunks).find(([k]) => diffPathsMatch(k, df) || diffPathsMatch(df, k))?.[1];
        if (hunks?.some(h => span.line! >= h.startLine - 15 && span.line! <= h.endLine + 15)) {
          strong = true;
          break;
        }
      }
    }

    if (strong) {
      span.score += 100;
      span.isDiffMatched = true;
      span.isStrongDiffMatch = true;
    } else if (!span.isNoise) {
      span.score += 60;
      span.isDiffMatched = true;
    }
  }

  const diffMatched = spans.filter(s => s.isDiffMatched);
  if (diffMatched.length === 0) return null;

  let outerWrapperDemoted = false;
  for (const span of spans) {
    if (span.isOuterWrapper && !span.isDiffMatched) {
      span.score -= 30;
      outerWrapperDemoted = true;
    } else if (span.hasError) {
      span.score += 20;
    }
    if (span.isNoise && !span.isStrongDiffMatch) {
      span.score -= 50;
    }
  }

  // +35 immediate caller/callee boost around diff-matched spans
  const matchedCallerNames = new Set<string>();
  const matchedCalleeNames = new Set<string>();
  for (const m of diffMatched) {
    if (m.caller) matchedCallerNames.add(m.caller);
    if (m.callee) matchedCalleeNames.add(m.callee);
  }
  for (const span of spans) {
    if (!span.isDiffMatched && (matchedCallerNames.has(span.name) || matchedCalleeNames.has(span.name))) {
      span.score += 35;
    }
    if (span.caller && diffMatched.some(m => m.name === span.caller)) {
      span.score += 35;
    }
    if (span.callee && diffMatched.some(m => m.name === span.callee)) {
      span.score += 35;
    }
  }

  // Preserve backward-compatible order when gitDiff was not passed and no outer wrapper was demoted
  if (!gitDiff && !outerWrapperDemoted) {
    return null;
  }

  const rankedMatched = [...diffMatched].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.order - b.order;
  });

  const topTargets = rankedMatched.slice(0, 3);
  const topMatched = topTargets[0]!;
  const diffMatchedHasError = diffMatched.some(s => s.hasError);

  const selectedNames: string[] = [];
  const pushUniqueName = (name: string | undefined) => {
    const trimmed = name?.trim();
    if (!trimmed) return;
    if (!selectedNames.includes(trimmed) && selectedNames.length < 8) {
      selectedNames.push(trimmed);
    }
  };

  // Optional endpoint (e.g., POST /oauth/callback) if present and not an outer wrapper
  const endpoint = afterObj?.endpoint ?? beforeObj?.endpoint;
  if (endpoint && !outerWrapperDemoted) {
    pushUniqueName(endpoint);
  }

  // Causal chain for top diff-matched targets: caller -> matchedSpan -> callee
  const orderedTargets = [...topTargets].sort((a, b) => a.order - b.order);
  for (const target of orderedTargets) {
    if (target.caller && !OUTER_WRAPPER_SPAN_NAMES.has(target.caller)) {
      pushUniqueName(target.caller);
    } else if (target.caller && target === topMatched && !diffMatched.some(m => m.name === target.caller)) {
      // Include immediate caller if non-diff caller helps contextualize, unless it's a failing outer throw wrapper
      const callerSpan = spans.find(s => s.name === target.caller);
      if (!callerSpan?.hasError) {
        pushUniqueName(target.caller);
      }
    }
    pushUniqueName(target.name);
    if (target.callee) {
      const calleeSpan = spans.find(s => s.name === target.callee);
      if (!calleeSpan?.isNoise) {
        pushUniqueName(target.callee);
      }
    }
  }

  // Also append any child span whose caller is one of our selected diff-matched targets
  for (const span of spans) {
    if (selectedNames.length >= 8) break;
    if (!span.isNoise && !span.isOuterWrapper && span.caller && topTargets.some(t => t.name === span.caller)) {
      pushUniqueName(span.name);
    }
  }

  return {
    callPath: selectedNames,
    topDiffSpanName: topMatched.name,
    diffMatchedHasError,
    outerWrapperDemoted,
  };
}

function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '[unserializable]';
  }
}

/**
 * Distills a compact, scrubbed before/after trace diff from failing and passing
 * Pinpoint traces, scrubbing all sensitive values BEFORE applying the max-char cap.
 */
export function distillPinpointTraceDiff(
  beforeTrace: PinpointTraceRecord | string | null | undefined,
  afterTrace: PinpointTraceRecord | string | null | undefined,
  options: PinpointBridgeDistillOptions = {},
): PinpointBridgeDistillation {
  const config = resolvePinpointBridgeConfig(options.env, options.settings);
  const enabled = options.enabled ?? true;
  const maxChars = options.maxChars ?? config.maxChars;

  const beforeObj: PinpointTraceRecord | null = typeof beforeTrace === 'string'
    ? { rawSummary: beforeTrace, ok: false }
    : (beforeTrace ?? null);
  const afterObj: PinpointTraceRecord | null = typeof afterTrace === 'string'
    ? { rawSummary: afterTrace, ok: true }
    : (afterTrace ?? null);

  if (!enabled) {
    return {
      enabled: false,
      skippedReason: 'bridge_disabled',
      title: '',
      text: '',
      charCount: 0,
      beforeStatus: normalizeStatus(beforeObj, 'unknown'),
      afterStatus: normalizeStatus(afterObj, 'unknown'),
      callPath: [],
      diffSummary: '',
      filesChanged: [],
      redactedCount: 0,
      redactionCounts: {},
      truncated: false,
    };
  }

  const hasBefore = beforeObj !== null;
  const hasAfter = afterObj !== null;
  const beforeStatus = hasBefore ? normalizeStatus(beforeObj, 'fail') : 'none';
  const afterStatus = hasAfter ? normalizeStatus(afterObj, 'pass') : 'unresolved';
  const statusLabel = hasBefore && hasAfter
    ? `${beforeStatus} -> ${afterStatus}`
    : hasBefore
      ? `${beforeStatus} (unresolved)`
      : afterStatus;

  const ranked = rankCallPathWithGitDiff(beforeObj, afterObj, options);
  let rawCallPath: string[];
  if (ranked) {
    rawCallPath = ranked.callPath;
  } else {
    rawCallPath = extractCallPath(afterObj);
    for (const hop of extractCallPath(beforeObj)) {
      if (!rawCallPath.includes(hop)) rawCallPath.push(hop);
    }
  }

  const filesSet = new Set<string>([
    ...extractFiles(beforeObj),
    ...extractFiles(afterObj),
    ...(options.filesChanged ?? []).map(f => f.trim()).filter(Boolean),
    ...(options.gitDiff?.filesChanged ?? []).map(f => f.trim()).filter(Boolean),
  ]);

  const counts: Record<string, number> = {};
  const callPath = rawCallPath.map(hop => scrubLabel(hop, counts));
  const filesChanged = [...filesSet].map(f => scrubLabel(f, counts));

  const beforeValidSpans = validSpansOf(beforeObj);
  const afterValidSpans = validSpansOf(afterObj);
  const beforeSpans = new Set(beforeValidSpans.map(s => s.name));
  const afterSpans = new Set(afterValidSpans.map(s => s.name));
  const addedSpans = hasBefore && hasAfter ? [...afterSpans].filter(s => !beforeSpans.has(s)) : [];
  const removedSpans = hasBefore && hasAfter ? [...beforeSpans].filter(s => !afterSpans.has(s)) : [];

  const spanErrors = beforeValidSpans
    .map(s => (typeof s.error === 'string' ? s.error.trim() : ''))
    .filter((e): e is string => Boolean(e) && e !== beforeObj?.error?.trim());
  const beforeErrors = [
    ...(beforeObj?.error?.trim() ? [beforeObj.error.trim()] : []),
    ...spanErrors,
    ...(beforeObj?.rawSummary?.trim() ? [beforeObj.rawSummary.trim()] : []),
  ];
  let beforeErr = beforeErrors.length > 0 ? beforeErrors.join('; ') : undefined;
  if (ranked?.topDiffSpanName && !ranked.diffMatchedHasError && beforeErr) {
    beforeErr = `${ranked.topDiffSpanName} [trace error: ${beforeErr}]`;
  }
  const afterNote = afterObj?.error
    ?? afterObj?.rawSummary;

  const diffParts: string[] = [`Status: ${statusLabel}`];
  if (beforeErr) diffParts.push(`Before: ${beforeErr}`);
  if (afterNote) diffParts.push(`After: ${afterNote}`);
  if (addedSpans.length > 0) diffParts.push(`Added spans: ${addedSpans.join(', ')}`);
  if (removedSpans.length > 0) diffParts.push(`Removed spans: ${removedSpans.join(', ')}`);
  if (typeof beforeObj?.durationMs === 'number' && typeof afterObj?.durationMs === 'number') {
    diffParts.push(`Duration: ${beforeObj.durationMs}ms -> ${afterObj.durationMs}ms`);
  }

  const rawDiffSummary = diffParts.join(' | ');
  const diffRedacted = scrubAndTruncate(rawDiffSummary, maxChars);
  for (const [k, v] of Object.entries(diffRedacted.counts)) {
    counts[k] = (counts[k] ?? 0) + v;
  }

  const prefix = options.scenarioId
    ? `Pinpoint [${options.scenarioId}]`
    : options.project
      ? `Pinpoint [${options.project}]`
      : 'Pinpoint runtime diff';
  const entry = callPath[0] ?? 'trace';
  const titleScrubbed = scrubAndTruncate(`${prefix} ${entry}: ${statusLabel}`, 120);
  for (const [k, v] of Object.entries(titleScrubbed.counts)) {
    counts[k] = (counts[k] ?? 0) + v;
  }

  const lines: string[] = [
    `${prefix}: ${statusLabel}`,
    ...(callPath.length > 0 ? [`Call path: ${callPath.join(' -> ')}`] : []),
    ...(filesChanged.length > 0 ? [`Files: ${filesChanged.join(', ')}`] : []),
    diffRedacted.text,
  ];
  if (beforeValidSpans.length || afterValidSpans.length) {
    const spanDetails = [...beforeValidSpans, ...afterValidSpans]
      .filter(s => s.args !== undefined || s.output !== undefined)
      .slice(0, 4)
      .map(s => `${s.name}(${s.args !== undefined ? safeJsonStringify(s.args) : ''}) -> ${s.output !== undefined ? safeJsonStringify(s.output) : (s.status ?? 'ok')}`);
    if (spanDetails.length > 0) {
      lines.push(`Spans: ${spanDetails.join('; ')}`);
    }
  }

  const scrubbedFull = scrubAndTruncate(lines.join('\n'), maxChars);
  for (const [k, v] of Object.entries(scrubbedFull.counts)) {
    counts[k] = (counts[k] ?? 0) + v;
  }

  const totalRedacted = Object.values(counts).reduce((sum, n) => sum + n, 0);

  return {
    enabled: true,
    title: titleScrubbed.text,
    text: scrubbedFull.text,
    charCount: scrubbedFull.text.length,
    beforeStatus,
    afterStatus,
    callPath,
    diffSummary: diffRedacted.text,
    filesChanged,
    redactedCount: totalRedacted,
    redactionCounts: counts,
    truncated: scrubbedFull.truncated,
  };
}

function isPassingTraceRecord(trace: PinpointTraceRecord): boolean {
  if (trace.ok === true) return true;
  if (typeof trace.status === 'number' && trace.status >= 200 && trace.status < 300) return true;
  if (typeof trace.status === 'string' && /^(?:pass|ok|2\d\d)$/i.test(trace.status.trim())) return true;
  return false;
}

function isFailingTraceRecord(trace: PinpointTraceRecord): boolean {
  if (trace.ok === false) return true;
  if (typeof trace.error === 'string' && trace.error.trim().length > 0) return true;
  if (typeof trace.status === 'number' && trace.status >= 400) return true;
  if (typeof trace.status === 'string' && /^(?:fail|error|[45]\d\d)$/i.test(trace.status.trim())) return true;
  return validSpansOf(trace).some(s => s.ok === false || Boolean(typeof s.error === 'string' && s.error.trim()));
}

function traceTargetKey(trace: PinpointTraceRecord): string | null {
  if (typeof trace.endpoint === 'string' && trace.endpoint.trim()) return trace.endpoint.trim();
  if (typeof trace.entryPoint === 'string' && trace.entryPoint.trim()) return trace.entryPoint.trim();
  return null;
}

export interface SelectedPinpointTracePair {
  before: PinpointTraceRecord | null;
  after: PinpointTraceRecord | null;
  verified: boolean;
}

/**
 * Picks the representative before/after pair from a chronological JSONL trace list.
 * Before/after pairing requires matching endpoint/entryPoint so an unrelated passing
 * request (e.g. `GET /health` 200) is never paired with an earlier failing endpoint
 * (e.g. `POST /checkout` 500).
 */
export function selectPinpointBeforeAfterTraces(traces: readonly PinpointTraceRecord[]): SelectedPinpointTracePair {
  if (traces.length === 0) {
    return { before: null, after: null, verified: false };
  }
  const latest = traces[traces.length - 1]!;
  if (isPassingTraceRecord(latest) && !isFailingTraceRecord(latest)) {
    const latestTarget = traceTargetKey(latest);
    let latestMatchingFail: PinpointTraceRecord | null = null;
    let anyEarlierFail = false;
    for (let i = traces.length - 2; i >= 0; i--) {
      const candidate = traces[i]!;
      if (!isFailingTraceRecord(candidate)) continue;
      anyEarlierFail = true;
      const candidateTarget = traceTargetKey(candidate);
      if (latestTarget !== null && candidateTarget === latestTarget) {
        latestMatchingFail = candidate;
        break;
      }
    }
    // Verified when a failing endpoint now passes (matching a real endpoint/entryPoint),
    // or when all traces in the file pass. Two targetless traces (null === null) never pair.
    const verified = latestMatchingFail !== null || !anyEarlierFail;
    return { before: latestMatchingFail, after: latest, verified };
  }
  return { before: latest, after: null, verified: false };
}

export interface CapturePinpointTraceOptions {
  cwd: string;
  project?: string;
  platformSource?: string;
  /** Active session's `memory_session_id` so the trace lives with its session instead of a manual session. */
  memorySessionId?: string;
  /** Active turn's prompt number within `memorySessionId`. */
  promptNumber?: number;
  /** Active session start timestamp (epoch ms); trace files and timestamped records older than this are ignored as stale. */
  sessionStartedAtEpoch?: number;
  /**
   * Latest private-turn/completion timestamp (epoch ms) from a PRIOR completed session in
   * this checkout/project. When set:
   * - If `latestPrivateTurnEpoch >= sessionStartedAtEpoch` (or `sessionStartedAtEpoch` is absent),
   *   capture is refused (`private_turn_overlap`) because a private turn overlapped this session.
   * - Otherwise (`latestPrivateTurnEpoch < sessionStartedAtEpoch`), untimestamped trace records
   *   and traces before `sessionStartedAtEpoch` are dropped so prior private traces never leak.
   */
  latestPrivateTurnEpoch?: number;
  /**
   * True when the current session OR any active/overlapping session in the same checkout/project
   * has a private turn; capture is refused immediately without reading `.pinpoint/traces.jsonl`.
   */
  privateTurnOverlap?: boolean;
  /** Checkout branch at capture (null when detached). */
  branch?: string | null;
  /** Checkout HEAD commit SHA at capture (for branch-scoped memory). */
  commitSha?: string | null;
  env?: NodeJS.ProcessEnv;
  settings?: PinpointBridgeSettingsInput;
}

export type CapturePinpointTraceResult =
  | {
      captured: true;
      observationId: number;
      duplicate: boolean;
      inserted: boolean;
      verified: boolean;
      distilled: PinpointBridgeDistillation;
    }
  | {
      captured: false;
      reason: 'bridge_disabled' | 'private_turn_overlap' | 'no_traces_file' | 'stale_trace_file' | 'traces_too_large' | 'no_valid_traces' | 'save_failed';
    };

/**
 * Reads `<cwd>/.pinpoint/traces.jsonl`, parses & distills the scrubbed trace summary,
 * and persists it via `saveMemory()` with a deterministic `sourceFingerprint`.
 * Returns `{ captured: true, inserted: true, duplicate: false, ... }` ONLY when
 * `saveMemory()` really inserted a NEW row for the current session; callers must NOT
 * skip passive summarization when `inserted: false`, `duplicate: true`, or `captured: false`.
 */
export function capturePinpointTraceMemory(
  dbManager: DatabaseManager,
  defaultProject: string,
  options: CapturePinpointTraceOptions,
): CapturePinpointTraceResult {
  const config = resolvePinpointBridgeConfig(options.env, options.settings);
  if (!config.enabled) {
    return { captured: false, reason: 'bridge_disabled' };
  }
  const sessionStart =
    typeof options.sessionStartedAtEpoch === 'number' &&
    Number.isFinite(options.sessionStartedAtEpoch) &&
    options.sessionStartedAtEpoch > 0
      ? options.sessionStartedAtEpoch
      : 0;
  const privateCutoff =
    typeof options.latestPrivateTurnEpoch === 'number' &&
    Number.isFinite(options.latestPrivateTurnEpoch) &&
    options.latestPrivateTurnEpoch > 0
      ? options.latestPrivateTurnEpoch
      : 0;
  // Never read untagged .pinpoint/traces.jsonl when this session or any active/overlapping
  // session in the same checkout has a private turn (privateCutoff >= sessionStart).
  if (options.privateTurnOverlap === true || (privateCutoff > 0 && (sessionStart === 0 || privateCutoff >= sessionStart))) {
    return { captured: false, reason: 'private_turn_overlap' };
  }
  const cwd = options.cwd.trim();
  if (!cwd) {
    return { captured: false, reason: 'no_traces_file' };
  }

  const tracesPath = join(cwd, PINPOINT_TRACES_REL_PATH);
  let rawJsonl: string;
  try {
    if (!existsSync(tracesPath)) {
      return { captured: false, reason: 'no_traces_file' };
    }
    const stat = statSync(tracesPath);
    if (!stat.isFile() || stat.size === 0) {
      return { captured: false, reason: 'no_valid_traces' };
    }
    if (
      typeof options.sessionStartedAtEpoch === 'number' &&
      Number.isFinite(options.sessionStartedAtEpoch) &&
      options.sessionStartedAtEpoch > 0 &&
      stat.mtimeMs < options.sessionStartedAtEpoch
    ) {
      return { captured: false, reason: 'stale_trace_file' };
    }
    if (stat.size > PINPOINT_MAX_TRACES_FILE_BYTES) {
      logger.warn('INGEST', 'Pinpoint traces.jsonl exceeds size limit; skipping bridge capture', {
        tracesPath,
        size: stat.size,
      });
      return { captured: false, reason: 'traces_too_large' };
    }
    rawJsonl = readFileSync(tracesPath, 'utf-8');
  } catch {
    return { captured: false, reason: 'no_traces_file' };
  }

  try {
    const parsedTraces = parsePinpointTracesJsonl(rawJsonl);
    const requireTimestamps = privateCutoff > 0;

    // Exclude traces recorded before the current session started. When any prior completed
    // session in this checkout had a private turn (guaranteed < sessionStart by the overlap
    // gate above), untimestamped lines cannot prove they came from this session and are dropped.
    const traces = sessionStart > 0
      ? parsedTraces.filter(trace => {
          if (trace.timestampMs === undefined) {
            return !requireTimestamps;
          }
          return trace.timestampMs >= sessionStart;
        })
      : parsedTraces;

    if (traces.length === 0) {
      return { captured: false, reason: 'no_valid_traces' };
    }

    const { before, after, verified } = selectPinpointBeforeAfterTraces(traces);
    const project = options.project?.trim() || defaultProject;
    const distilled = distillPinpointTraceDiff(before, after, {
      project,
      maxChars: config.maxChars,
      enabled: true,
      env: options.env,
      settings: options.settings,
    });
    if (!distilled.enabled || !distilled.text.trim()) {
      return { captured: false, reason: 'no_valid_traces' };
    }

    // Deliberately omit commitSha and volatile traceIds (beforeId/afterId) so making a git
    // commit mid-session or re-running an identical trace with a fresh traceId does not make
    // an unchanged trace summary look new and skip subsequent Stop summaries.
    const fingerprintSeed = JSON.stringify({
      project,
      memorySessionId: options.memorySessionId ?? null,
      beforeStatus: distilled.beforeStatus,
      afterStatus: distilled.afterStatus,
      callPath: distilled.callPath,
      diffSummary: distilled.diffSummary,
      filesChanged: distilled.filesChanged,
      verified,
    });
    const sourceFingerprint = `pinpoint-bridge:${createHash('sha256').update(fingerprintSeed).digest('hex')}`;
    const rawEndpoint = after?.endpoint ?? before?.endpoint;
    const rawEntryPoint = after?.entryPoint ?? before?.entryPoint ?? distilled.callPath[0];
    // Scrub endpoint and entryPoint with the full Pinpoint bridge scrubber before saving
    // metadata so query tokens, URL-encoded params, and emails never persist in metadata.
    const endpoint = rawEndpoint ? redactSensitiveContent(rawEndpoint).redacted.trim() || undefined : undefined;
    const entryPoint = rawEntryPoint ? redactSensitiveContent(rawEntryPoint).redacted.trim() || undefined : undefined;

    const saved = saveMemory(dbManager, defaultProject, {
      project,
      title: distilled.title,
      text: distilled.text,
      ...(options.memorySessionId ? { memorySessionId: options.memorySessionId } : {}),
      ...(options.promptNumber !== undefined ? { promptNumber: options.promptNumber } : {}),
      ...(options.branch !== undefined ? { branch: options.branch } : {}),
      ...(options.commitSha !== undefined ? { commitSha: options.commitSha } : {}),
      metadata: {
        source: 'pinpoint-bridge',
        sourceFingerprint,
        ...(options.platformSource ? { platformSource: options.platformSource } : {}),
        verified,
        pinpointBridge: {
          source: 'pinpoint-bridge',
          verified,
          beforeStatus: distilled.beforeStatus,
          afterStatus: distilled.afterStatus,
          callPath: distilled.callPath,
          diffSummary: distilled.diffSummary,
          filesChanged: distilled.filesChanged,
          redactedCount: distilled.redactedCount,
          ...(endpoint ? { endpoint } : {}),
          ...(entryPoint ? { entryPoint } : {}),
        },
      },
    });
    const inserted = saved.inserted === true && !saved.duplicate;
    return {
      captured: true,
      observationId: saved.id,
      duplicate: !inserted,
      inserted,
      verified,
      distilled,
    };
  } catch (error) {
    logger.warn(
      'INGEST',
      'Pinpoint bridge capture failed; falling back to passive observer',
      { project: options.project ?? defaultProject, cwd },
      error instanceof Error ? error : new Error(String(error)),
    );
    return { captured: false, reason: 'save_failed' };
  }
}
