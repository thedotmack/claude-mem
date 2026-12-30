import { createHash } from 'node:crypto';

const MUTATIONS = new Set([
  'edit', 'write', 'multiedit', 'notebookedit', 'write_file', 'edit_file', 'apply_patch',
  'replace', 'apply_diff', 'insert_content', 'search_and_replace',
  'replace_file_content', 'multi_replace_file_content', 'write_to_file', 'create_file',
  'delete_file', 'patch', 'fileedit',
]);
const DISCOVERY = new Set(['glob', 'ls', 'list_dir', 'find_by_name']);
const SHELL = new Set(['bash', 'run_command', 'exec_command', 'powershell']);
const READ = new Set(['read', 'read_file', 'view_file']);

export function isProtectedMutatingTool(toolName: string): boolean {
  const lower = toolName.toLowerCase();
  if (MUTATIONS.has(lower)) return true;
  // Protect MCP tools whose trailing tool name is a mutating operation (e.g. mcp__filesystem__write_file).
  if (lower.startsWith('mcp__')) {
    const trailing = lower.split('__').pop();
    if (trailing && MUTATIONS.has(trailing)) return true;
  }
  return false;
}

interface ReadContext {
  promptNumber: number;
  cwd?: string | null;
  agentId?: string | null;
  branch?: string | null;
  commitSha?: string | null;
}

export interface WriteTriageEvent extends ReadContext {
  toolName: string;
  toolInput?: unknown;
  toolResponse?: unknown;
}

export interface ReadFingerprint extends ReadContext {
  filePath: string;
  offset: number | null;
  limit: number | null;
  outputHash: string;
}

export interface WriteTriageResult {
  action: 'skip' | 'keep';
  reason?: string;
  readFingerprint: ReadFingerprint | null;
}

// Worker ingestion stringifies the payload, which may already be a JSON string.
function decode(value: unknown): unknown {
  for (let i = 0; i < 2 && typeof value === 'string' && /^\s*[{"\[]/.test(value); i++) {
    try {
      value = JSON.parse(value);
    } catch {
      break;
    }
  }
  return value;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const RAW_FAILURE = /\b(?:(?:process\s+)?exited\s+with\s+(?:exit\s+)?(?:code|status)\s+[1-9]\d*|exit code\s+[1-9]\d*|command failed|(?:type|syntax)?error:|fail\s|traceback\b)/i;

function isNonZeroExitCode(value: unknown): boolean {
  if (typeof value === 'number') return Number.isFinite(value) && value !== 0;
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    if (/^[1-9]\d*$/.test(trimmed)) return true;
    return trimmed === 'error' || trimmed === 'failed' || trimmed === 'failure';
  }
  return false;
}

function failed(output: unknown): boolean {
  if (typeof output === 'string') return RAW_FAILURE.test(output);
  if (Array.isArray(output)) return output.some(failed);
  if (!record(output)) return false;
  return [output.is_error, output.isError, output.is_interrupt, output.isInterrupt, output.interrupted]
    .some(flag => flag === true)
    || output.success === false || output.ok === false
    || [output.exitCode, output.exit_code, output.status].some(isNonZeroExitCode)
    || Boolean(output.error)
    || (typeof output.stderr === 'string' && /error|traceback|exception|failed/i.test(output.stderr))
    || [output.stdout, output.stderr, output.output, output.content, output.text, output.metadata].some(failed);
}

export function hasToolErrorOrFailure(_toolName: string, toolOutput: unknown): boolean {
  return failed(decode(toolOutput));
}

function cleanGit(input: unknown, output: unknown): boolean {
  const command = record(input) ? input.command ?? input.cmd ?? input.CommandLine : input;
  if (typeof command !== 'string') return false;
  const cmd = command.trim();
  const status = /^git[ \t]+status(?:[ \t]+(?:-s|--short|--porcelain))?$/.test(cmd);
  if (!status && !/^git[ \t]+diff(?:[ \t]+(?:--stat|--cached))?$/.test(cmd)) return false;

  if (record(output) && (output.stderr || (output.stdout === '' && output.output))) return false;
  const text = record(output) ? output.stdout ?? output.output : output;
  if (typeof text !== 'string') return false;
  return !text.trim() || (status && /^(?:On branch [^\r\n]+\r?\n\s*)?nothing to commit, working tree clean$/i.test(text.trim()));
}

function fingerprint(event: WriteTriageEvent, input: unknown, output: unknown): ReadFingerprint | null {
  if (!record(input) || output == null) return null;
  const filePath = input.file_path ?? input.filePath ?? input.path ?? input.Path ?? input.AbsolutePath;
  if (typeof filePath !== 'string' || !filePath.trim()) return null;
  const offset = input.offset ?? input.StartLine ?? null;
  const limit = input.limit ?? input.EndLine ?? null;
  if ((offset !== null && typeof offset !== 'number') || (limit !== null && typeof limit !== 'number')) return null;

  // Normalize object key order without losing array order or whitespace in file content.
  const normalized = typeof output === 'string' ? output : JSON.stringify(output, (_, value) =>
    record(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  const { promptNumber, cwd, agentId, branch, commitSha } = event;
  return {
    promptNumber, cwd, agentId, branch, commitSha, filePath, offset, limit,
    outputHash: createHash('sha256').update(normalized).digest('hex'),
  };
}

// Only a successful read can be the predecessor of a duplicate read.
export function evaluateWriteTriageRule(
  event: WriteTriageEvent,
  previousReadFingerprint?: ReadFingerprint | null,
): WriteTriageResult {
  const keep: WriteTriageResult = { action: 'keep', readFingerprint: null };
  if (isProtectedMutatingTool(event.toolName)) return keep;
  const name = event.toolName.toLowerCase();
  const output = decode(event.toolResponse);
  if (failed(output)) return keep;
  if (DISCOVERY.has(name)) return { action: 'skip', reason: 'discovery_tool', readFingerprint: null };
  if (SHELL.has(name) && cleanGit(decode(event.toolInput), output)) {
    return { action: 'skip', reason: 'clean_git', readFingerprint: null };
  }
  if (!READ.has(name)) return keep;
  const readFingerprint = fingerprint(event, decode(event.toolInput), output);
  if (!readFingerprint) return keep;
  const keys = Object.keys(readFingerprint) as (keyof ReadFingerprint)[];
  if (previousReadFingerprint && keys.every(key => previousReadFingerprint[key] === readFingerprint[key])) {
    return { action: 'skip', reason: 'duplicate_read', readFingerprint };
  }
  return { action: 'keep', readFingerprint };
}
