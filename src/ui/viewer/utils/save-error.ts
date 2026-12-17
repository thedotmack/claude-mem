import { SETTING_ISSUE_CODES, isSettingKey, type SettingIssue } from '../../../shared/settings-schema';

export const SAVE_ERROR_MAX_CHARS = 240;
const SAVE_ERROR_MAX_BODY_BYTES = 64 * 1024;
const SAVE_ERROR_BODY_READ_TIMEOUT_MS = 1000;

export interface SaveErrorResponse {
  status: number;
  statusText: string;
  text: () => Promise<string>;
  body?: ReadableStream<Uint8Array> | null;
}

async function cancelReader(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      reader.cancel().catch(() => {}),
      new Promise<void>(resolve => {
        timeoutId = setTimeout(resolve, SAVE_ERROR_BODY_READ_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }
}

async function readResponseText(response: SaveErrorResponse): Promise<string> {
  if (!response.body) {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        response.text(),
        new Promise<string>(resolve => {
          timeoutId = setTimeout(() => resolve(''), SAVE_ERROR_BODY_READ_TIMEOUT_MS);
        }),
      ]);
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
    }
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytesRead = 0;
  let raw = '';

  try {
    while (bytesRead < SAVE_ERROR_MAX_BODY_BYTES) {
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      const next = await Promise.race([
        reader.read(),
        new Promise<null>(resolve => {
          timeoutId = setTimeout(() => resolve(null), SAVE_ERROR_BODY_READ_TIMEOUT_MS);
        }),
      ]);
      if (timeoutId !== undefined) clearTimeout(timeoutId);
      if (next === null) {
        await cancelReader(reader);
        break;
      }
      if (next.done || next.value === undefined) {
        break;
      }

      const remaining = SAVE_ERROR_MAX_BODY_BYTES - bytesRead;
      const chunk = next.value.subarray(0, remaining);
      if (chunk.byteLength === 0) {
        await cancelReader(reader);
        break;
      }
      bytesRead += chunk.byteLength;
      raw += decoder.decode(chunk, { stream: bytesRead < SAVE_ERROR_MAX_BODY_BYTES });
      if (bytesRead >= SAVE_ERROR_MAX_BODY_BYTES || chunk.byteLength < next.value.byteLength) {
        await cancelReader(reader);
        break;
      }
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }

  return raw + decoder.decode();
}

function extractTruncatedStringField(raw: string, field: 'error' | 'message'): string | null {
  const match = raw.match(new RegExp(`"${field}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)`, 's'));
  if (!match) return null;
  try {
    return JSON.parse(`"${match[1]}"`) as string;
  } catch {
    return null;
  }
}

/**
 * Why the server refused a request, in its own words, on one line: the body's `error` and `message` (JSON, read up
 * to 64 KB within 1 s each), else the status text, else "HTTP <status>". Over HTTP/2 a response has no status text,
 * so the Fly host's gate (services/viewer-host/src/gate.ts, `{ error }` with no reason phrase) is said by its body.
 * Cut to SAVE_ERROR_MAX_CHARS with an ellipsis, so the cut shows.
 */
async function readRefusedResponse(response: SaveErrorResponse): Promise<{ reason: string; parsed: Record<string, unknown> | null }> {
  let raw = '';
  try {
    raw = await readResponseText(response);
  } catch {
    raw = '';
  }

  let parsed: Record<string, unknown> | null = null;
  try {
    const p = JSON.parse(raw);
    if (p !== null && typeof p === 'object' && !Array.isArray(p)) {
      parsed = p as Record<string, unknown>;
    }
  } catch {
    parsed = null;
  }

  if (parsed === null && new TextEncoder().encode(raw).byteLength >= SAVE_ERROR_MAX_BODY_BYTES) {
    const truncatedError = extractTruncatedStringField(raw, 'error');
    const truncatedMessage = extractTruncatedStringField(raw, 'message');
    if (truncatedError !== null || truncatedMessage !== null) {
      parsed = { error: truncatedError, message: truncatedMessage };
    }
  }

  let message: string | null = null;
  if (parsed !== null) {
    const err = typeof parsed.error === 'string' && parsed.error.trim().length > 0 ? parsed.error : null;
    const msg = typeof parsed.message === 'string' && parsed.message.trim().length > 0 ? parsed.message : null;
    const issues = parsed.issues;

    if (err !== null && msg !== null && err !== msg) {
      message = `${err}: ${msg}`;
    } else if (err !== null && Array.isArray(issues)) {
      const issueStr = (issues as unknown[])
        .map(i => {
          if (i === null || typeof i !== 'object' || Array.isArray(i)) return '';
          const issue = i as Record<string, unknown>;
          return [
            Array.isArray(issue.path) ? (issue.path as unknown[]).join('.') : '',
            typeof issue.message === 'string' ? issue.message : ''
          ].filter(Boolean).join(': ');
        })
        .filter(Boolean)
        .join('; ');
      message = issueStr.length > 0 ? `${err}: ${issueStr}` : err;
    } else if (err !== null) {
      message = err;
    } else if (msg !== null) {
      message = msg;
    }
  }

  if (message === null) {
    if (response.status === 401) {
      message = 'Unauthorized';
    } else if (response.statusText.length > 0) {
      message = response.statusText;
    } else {
      message = `HTTP ${response.status}`;
    }
  }

  const ctrlChars = /[\s\u0000-\u001f\u007f]+/g;
  const normalize = (s: string) => s.replace(ctrlChars, ' ').trim();
  let normalized = normalize(message);

  if (normalized.length === 0) {
    if (response.status === 401) {
      normalized = 'Unauthorized';
    } else if (response.statusText.length > 0) {
      normalized = normalize(response.statusText);
    }
    if (normalized.length === 0) {
      normalized = `HTTP ${response.status}`;
    }
  }

  if ([...normalized].length > SAVE_ERROR_MAX_CHARS) {
    normalized = [...normalized].slice(0, SAVE_ERROR_MAX_CHARS - 1).join('') + '\u2026';
  }

  return { reason: normalized, parsed };
}

export async function describeRefusedResponse(response: SaveErrorResponse): Promise<string> {
  return (await readRefusedResponse(response)).reason;
}

export async function readSettingsSaveFailure(response: SaveErrorResponse): Promise<{ reason: string; issues: SettingIssue[] }> {
  const { reason, parsed } = await readRefusedResponse(response);
  const issues: SettingIssue[] = [];
  if (Array.isArray(parsed?.issues)) {
    for (const issue of parsed.issues as unknown[]) {
      if (!issue || typeof issue !== 'object' || !('key' in issue) || typeof issue.key !== 'string'
        || !isSettingKey(issue.key) || !('code' in issue) || !('params' in issue)
        || !issue.params || typeof issue.params !== 'object' || Array.isArray(issue.params)) continue;
      const code = SETTING_ISSUE_CODES.find(value => value === issue.code);
      if (!code) continue;
      const params: SettingIssue['params'] = {};
      for (const [key, value] of Object.entries(issue.params)) {
        if ((key === 'min' || key === 'max') && typeof value === 'number' && Number.isFinite(value)) params[key] = value;
      }
      issues.push({ key: issue.key, code, params });
    }
  }
  return { reason: `✗ Error: ${reason}`, issues };
}

export async function describeSaveFailure(response: SaveErrorResponse): Promise<string> {
  const reason = await describeRefusedResponse(response);
  console.error('Settings save failed:', response.status, reason);
  return `\u2717 Error: ${reason}`;
}
