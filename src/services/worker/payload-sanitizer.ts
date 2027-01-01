import { OBS_PROMPT_FIELD_MAX_CHARS } from '../../sdk/prompts.js';
import { retainTextHeadTail } from '../../shared/text-truncation.js';

const LOCKFILES = new Set([
  'package-lock.json', 'bun.lock', 'bun.lockb', 'pnpm-lock.yaml', 'yarn.lock',
  'Cargo.lock', 'poetry.lock', 'uv.lock', 'Gemfile.lock', 'composer.lock', 'go.sum',
  'npm-shrinkwrap.json', 'deno.lock', 'Pipfile.lock', 'pdm.lock', 'pubspec.lock', 'mix.lock',
  'Podfile.lock', 'Package.resolved', 'packages.lock.json', 'flake.lock', '.terraform.lock.hcl',
]);

function isLockfile(path: string): boolean {
  return LOCKFILES.has(path.split(/[\\/]/).pop()!);
}

function omitDiff(path: string): boolean {
  return isLockfile(path) || /(?:\.min\.(?:js|css)|\.map)$/.test(path);
}

function diffPath(header: string): string {
  return header.slice(4).split('\t', 1)[0].trim().replace(/^"|"$/g, '').replace(/^[ab]\//, '');
}

function isFilePair(lines: string[], i: number): boolean {
  return lines[i]?.startsWith('--- ') && lines[i + 1]?.startsWith('+++ ');
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function consumeDiffBody(lines: string[], start: number): number {
  let cursor = start;
  while (cursor < lines.length && !isFilePair(lines, cursor)) {
    const line = lines[cursor];
    if (line.startsWith('Binary files ')) {
      cursor++;
      continue;
    }
    const hunk = HUNK_HEADER.exec(line);
    if (!hunk) break;
    let oldRem = hunk[2] === undefined ? 1 : Number(hunk[2]);
    let newRem = hunk[4] === undefined ? 1 : Number(hunk[4]);
    cursor++;
    while (cursor < lines.length && (oldRem > 0 || newRem > 0)) {
      const hunkLine = lines[cursor];
      if (hunkLine.startsWith(' ')) {
        oldRem--;
        newRem--;
        cursor++;
      } else if (hunkLine.startsWith('-')) {
        if (oldRem === 0) break;
        oldRem--;
        cursor++;
      } else if (hunkLine.startsWith('+')) {
        if (newRem === 0) break;
        newRem--;
        cursor++;
      } else if (hunkLine.startsWith('\\ No newline')) {
        cursor++;
      } else {
        break;
      }
    }
    while (cursor < lines.length && lines[cursor].startsWith('\\ No newline')) cursor++;
  }
  return cursor;
}

// A git header may precede the unified headers, or stand alone for binary files.
// Stop at a new file or unrelated command output (which can include failures).
function compactLines(text: string): string {
  if (!text.includes('\n')) return text;
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const trailingNewline = text.endsWith('\n');
  if (trailingNewline) lines.pop();
  const result: string[] = [];
  let changed = false;
  for (let i = 0; i < lines.length;) {
    const git = /^diff --git "?a\/(.*?)"? "?b\/(.*?)"?$/.exec(lines[i]);
    let cursor = i;
    if (git) {
      cursor++;
      while (/^(?:index |(?:new|deleted) file mode |(?:old|new) mode |similarity index |rename (?:from|to) )/.test(lines[cursor])) cursor++;
    }
    const pair = isFilePair(lines, cursor);
    if (git || pair) {
      const target = pair ? diffPath(lines[cursor + 1]) : git![2];
      const path = target === '/dev/null' ? diffPath(lines[cursor]) : target;
      if (pair) cursor += 2;
      cursor = consumeDiffBody(lines, cursor);
      if (omitDiff(path)) {
        result.push(`[omitted diff for lockfile/generated file: ${path} (~${cursor - i} lines)]`);
        changed = true;
      } else {
        // Repeated added or deleted lines are part of the source patch.
        result.push(lines.slice(i, cursor).join(newline));
      }
      i = cursor;
      continue;
    }

    let end = i + 1;
    while (end < lines.length && lines[end] === lines[i]) end++;
    if (end - i >= 4) {
      result.push(lines[i], `[... repeated ${end - i - 1} more times]`);
      changed = true;
      i = end;
    } else {
      while (i < end) result.push(lines[i++]);
    }
  }
  return changed ? result.join(newline) + (trailingNewline ? newline : '') : text;
}

function compactOutput(text: string, limit?: number): string {
  const value = compactLines(text);
  if (limit === undefined || value.length <= limit) return value;
  const { head, tail } = retainTextHeadTail(value, limit * 0.6, limit * 0.3);
  return `${head}\n[... elided ${value.length - head.length - tail.length} chars from middle ...]\n${tail}`;
}

// HTTP ingestion JSON-encodes fields. Keep the original bytes and object identity
// when no rule applies, including native Edit payloads used by compactEditOutput.
function decode(value: unknown): unknown {
  if (typeof value !== 'string' || !/^\s*[{"\[]/.test(value)) return value;
  try { return JSON.parse(value); } catch { return value; }
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const BODY_KEYS = ['old_string', 'new_string', 'oldString', 'newString', 'originalFile', 'content', 'text', 'patch', 'stdout'];

function compactLockfile(value: unknown, path: string): unknown {
  const summary = (length: number) => `[omitted lockfile body: ${path} (${length} chars)]`;
  if (typeof value === 'string') return value.length > 2000 ? summary(value.length) : value;
  if (!record(value)) return value;
  const view = { ...value };
  let changed = false;
  for (const key of BODY_KEYS) {
    const body = value[key];
    if (typeof body === 'string' && body.length > 2000) {
      view[key] = summary(body.length);
      changed = true;
    }
  }
  if (Array.isArray(value.structuredPatch) && JSON.stringify(value.structuredPatch).length > 2000) {
    view.structuredPatch = `[omitted lockfile patch: ${path} (${value.structuredPatch.length} hunks)]`;
    changed = true;
  }
  if (record(value.file) && typeof value.file.content === 'string' && value.file.content.length > 2000) {
    view.file = { ...value.file, content: summary(value.file.content.length) };
    changed = true;
  }
  return changed ? view : value;
}

/** Build an observer-only view. Never mutate the captured fields or call a provider. */
export function sanitizeObservationFields(
  fields: { toolName?: string; toolInput: unknown; toolOutput: unknown },
  options: { enabled?: boolean; maxOutputChars?: number; truncate?: boolean } = {},
): { toolInput: unknown; toolOutput: unknown } {
  let { toolInput, toolOutput } = fields;
  if (options.enabled === false) return { toolInput, toolOutput };
  const limit = options.truncate === false ? undefined : (options.maxOutputChars ?? OBS_PROMPT_FIELD_MAX_CHARS);
  const output = decode(toolOutput);
  let view = output;
  if (fields.toolName === 'Read' || fields.toolName === 'Edit') {
    const input = decode(toolInput);
    const path = record(input) ? input.file_path ?? input.filePath ?? input.path : input;
    if (typeof path === 'string' && isLockfile(path)) {
      const parameters = record(input) ? compactLockfile(input, path) : input;
      if (parameters !== input) toolInput = parameters;
      // A plain Read of package-lock.json can itself be valid JSON.
      const rawLock = fields.toolName === 'Read' && record(output)
        && ('lockfileVersion' in output || 'packages' in output || 'dependencies' in output);
      if (rawLock) {
        const body = typeof toolOutput === 'string' ? toolOutput : JSON.stringify(output);
        if (body.length > 2000) view = compactLockfile(body, path);
      } else {
        view = compactLockfile(output, path);
      }
    }
  }
  if (typeof view === 'string') {
    view = compactOutput(view, limit);
  } else if (record(view)) {
    let streams = view;
    for (const key of ['stdout', 'stderr']) {
      const stream = streams[key];
      if (typeof stream !== 'string') continue;
      const next = compactOutput(stream, limit);
      if (next !== stream) streams = { ...streams, [key]: next };
    }
    view = streams;
  }
  return { toolInput, toolOutput: view === output ? toolOutput : view };
}
