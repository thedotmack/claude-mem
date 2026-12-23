/**
 * Pure, zero-I/O tool-error qualification across OpenCode, Pi, and DeepSeek Harness.
 *
 * Every parser stops before echoed argument payloads (`Arguments provided:` /
 * `Received arguments:`) and selects at most one host format per message.
 */
import { retainTextHeadTail } from '../shared/text-truncation.js';

export interface ValidationIssue {
  path: string;
  message: string;
}

export interface QualifiedToolError {
  is_error: true;
  error: string;
  validationIssues?: ValidationIssue[];
}

// Parity with OpenCode's own rejected-call list, which pins five issues plus a
// count trailer (the parser this module took over from tool-call-guidance.ts).
export const MAX_VALIDATION_ISSUES = 5;
// Abuse protection, not a measurement: path and message are host text stored
// in observation metadata. Real ones are a key path and a one-line reason, so
// these keep them whole while a pathological one cannot grow the stored record.
// 120 matches the guidance module's MAX_DESCRIPTION_CHARS.
export const MAX_VALIDATION_PATH_CHARS = 120;
export const MAX_VALIDATION_MESSAGE_CHARS = 200;
// Parity with the Pi extension's existing `text.slice(0, 100_000)` on stored
// tool results, now shared by Pi, DSH and the DSH plugin.
export const MAX_TOOL_ERROR_CHARS = 100_000;

const OPENCODE_HEADER_RE = /^Invalid arguments for tool\b/;
const OPENCODE_STOP_RE = /^(Arguments provided:|Update the arguments and call the tool again\.)\s*$/;
const PI_HEADER_RE = /^Validation failed for tool "[^"]+":\s*$/;
const PI_ARGS_STOP_RE = /^Received arguments:\s*$/;
const DSH_HEADER_RE = /^(?:Error: )?invalid arguments: /;

function normalizeDshPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "arguments") return "root";
  if (trimmed.startsWith("arguments.")) {
    const rest = trimmed.slice("arguments.".length);
    return rest || "root";
  }
  if (trimmed.startsWith("arguments[")) {
    return trimmed.slice("arguments".length);
  }
  return trimmed;
}

type DshFragmentRule = readonly [RegExp, (match: RegExpExecArray) => ValidationIssue];

const DSH_FRAGMENT_RULES: ReadonlyArray<DshFragmentRule> = [
  [/^missing required property "([^"]+)"$/, (m) => ({ path: normalizeDshPath(m[1]), message: "Missing key" })],
  [/^"([^"]+)" is not a declared property\b/, (m) => ({ path: normalizeDshPath(m[1]), message: "Undeclared key" })],
  [/^"([^"]+)" must be (.+)$/, (m) => ({ path: normalizeDshPath(m[1]), message: `Expected ${m[2].trim()}` })],
  [/^([A-Za-z_][A-Za-z0-9_.]*) must be a non-empty string$/, (m) => ({ path: normalizeDshPath(m[1]), message: "Expected non-empty string" })],
  [/^([A-Za-z_][A-Za-z0-9_.]*) must be less than or equal to \d+$/, (m) => ({ path: normalizeDshPath(m[1]), message: "Expected at most the allowed limit" })],
  [/^([A-Za-z_][A-Za-z0-9_.]*) must be greater than or equal to \d+$/, (m) => ({ path: normalizeDshPath(m[1]), message: "Expected at least the minimum" })],
  [/^([A-Za-z_][A-Za-z0-9_.]*) must be a positive integer$/, (m) => ({ path: normalizeDshPath(m[1]), message: "Expected positive integer" })],
  [/^([A-Za-z_][A-Za-z0-9_.]*) must be a non-negative integer$/, (m) => ({ path: normalizeDshPath(m[1]), message: "Expected non-negative integer" })],
  [/^([A-Za-z_][A-Za-z0-9_.]*) and [A-Za-z_][A-Za-z0-9_.]* must differ$/, (m) => ({ path: normalizeDshPath(m[1]), message: "Must differ" })],
  [
    /^invalid ([A-Za-z_][A-Za-z0-9_.]*): expected a (non-empty string|positive number|non-negative integer|positive integer)(?:, got .*)?$/,
    (m) => ({ path: normalizeDshPath(m[1]), message: `Expected ${m[2]}` }),
  ],
  [/^Parameter `([^`]+)` is required for command:/, (m) => ({ path: normalizeDshPath(m[1]), message: "Missing key" })],
  [/^Parameter `([^`]+)` is empty for command:/, (m) => ({ path: normalizeDshPath(m[1]), message: "Expected non-empty value" })],
];

function parseOpenCodeIssues(lines: string[], headerIndex: number): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  let trailer: ValidationIssue | undefined;
  for (let i = headerIndex + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (OPENCODE_STOP_RE.test(line)) break;
    const trailerLine = /^- (\.\.\.and \d+ more issues?)$/.exec(line);
    if (trailerLine) {
      trailer = { path: "", message: trailerLine[1] };
      continue;
    }
    const detail = /^- ([^\s:]+): (.+)$/.exec(line);
    if (!detail) continue;
    const [, path, rawMessage] = detail;
    if (issues.length < MAX_VALIDATION_ISSUES) {
      issues.push({ path, message: rawMessage.trim() });
    }
  }
  return trailer ? [...issues, trailer] : issues;
}

function parsePiIssues(lines: string[], headerIndex: number): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  for (let i = headerIndex + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (PI_ARGS_STOP_RE.test(line)) break;
    const detail = /^  - ([^\s:]+): (.+)$/.exec(line);
    if (!detail) continue;
    const [, path, rawMessage] = detail;
    if (issues.length < MAX_VALIDATION_ISSUES) {
      issues.push({ path, message: rawMessage.trim() });
    }
  }
  return issues;
}

function parseDshIssues(lines: string[], headerIndex: number): ValidationIssue[] {
  const body = lines[headerIndex].replace(DSH_HEADER_RE, "").trim();
  if (!body) return [];
  const issues: ValidationIssue[] = [];
  for (const fragment of body.split(/;\s+/)) {
    const trimmed = fragment.trim();
    if (!trimmed) continue;
    for (const [pattern, build] of DSH_FRAGMENT_RULES) {
      const match = pattern.exec(trimmed);
      if (match) {
        issues.push(build(match));
        break;
      }
    }
    if (issues.length >= MAX_VALIDATION_ISSUES) break;
  }
  return issues;
}

interface HostFormatSpec {
  readonly header: RegExp;
  readonly line0Only?: boolean;
  readonly parse: (lines: string[], headerIndex: number) => ValidationIssue[];
}

const HOST_FORMAT_SPECS: ReadonlyArray<HostFormatSpec> = [
  { header: OPENCODE_HEADER_RE, parse: parseOpenCodeIssues },
  { header: PI_HEADER_RE, parse: parsePiIssues },
  { header: DSH_HEADER_RE, line0Only: true, parse: parseDshIssues },
];

export function parseValidationIssues(message: unknown): ValidationIssue[] {
  if (typeof message !== "string" || !message) return [];
  const lines = message.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const spec of HOST_FORMAT_SPECS) {
      if (spec.line0Only && i !== 0) continue;
      if (spec.header.test(line)) {
        return spec.parse(lines, i);
      }
    }
  }
  return [];
}

export function boundValidationIssues(issues: readonly ValidationIssue[]): ValidationIssue[] {
  const bounded: ValidationIssue[] = [];
  for (const issue of issues) {
    if (bounded.length >= MAX_VALIDATION_ISSUES) break;
    const path = retainTextHeadTail(issue.path.trim(), MAX_VALIDATION_PATH_CHARS, 0).head;
    if (!path) continue;
    const message = retainTextHeadTail(issue.message.trim(), MAX_VALIDATION_MESSAGE_CHARS, 0).head;
    bounded.push({ path, message });
  }
  return bounded;
}

export function stripValidationArgumentsBlock(message: string): string {
  const lines = message.split(/\r?\n/);
  const headerIdx = lines.findIndex((line) => PI_HEADER_RE.test(line));
  if (headerIdx === -1) return message;
  const argsIdx = lines.findIndex((line, index) => index > headerIdx && PI_ARGS_STOP_RE.test(line));
  if (argsIdx === -1) return message;
  return lines.slice(0, argsIdx).join("\n").trimEnd();
}

export function buildQualifiedToolError(rawText: string, maxChars = MAX_TOOL_ERROR_CHARS): QualifiedToolError {
  // Whole code points only: the cut is stored as the observation's tool response,
  // and a lone surrogate has no UTF-8 form, so it lands as U+FFFD.
  const error = retainTextHeadTail(stripValidationArgumentsBlock(rawText), maxChars, 0).head;
  const issues = boundValidationIssues(parseValidationIssues(error));
  return issues.length > 0
    ? { is_error: true, error, validationIssues: issues }
    : { is_error: true, error };
}

type CanonicalIssueRule = readonly [RegExp, string | ((match: RegExpExecArray) => string)];

const CANONICAL_ISSUE_RULES: ReadonlyArray<CanonicalIssueRule> = [
  [/^(?:must have required property\b|Missing key$)/i, "Missing required key"],
  [/^(?:must NOT have additional properties\b|Undeclared key$)/i, "Undeclared key"],
  [/^(?:must be equal to one of\b|Invalid option\b)/i, "Invalid option"],
  [/^(?:must match (?:pattern|format)\b)/i, "Invalid format"],
  [
    /^(?:must be (?:a |an )?|Expected (?:a |an |non-empty |positive |non-negative )?)(string|number|integer|boolean|array|object)\b/i,
    (m) => `Expected ${m[1].toLowerCase()}`,
  ],
];

export function classifyValidationIssue(message: string): string {
  const trimmed = message.trim();
  for (const [pattern, label] of CANONICAL_ISSUE_RULES) {
    const match = pattern.exec(trimmed);
    if (match) {
      return typeof label === "function" ? label(match) : label;
    }
  }
  return "invalid value";
}
