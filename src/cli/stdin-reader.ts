
import { logger } from '../utils/logger.js';
import { WORKER_JSON_BODY_LIMIT_BYTES } from '../shared/worker-http-limits.js';
import type { Readable } from 'node:stream';

function isStdinAvailable(stdin: Readable & { isTTY?: boolean }): boolean {
  try {

    if (stdin.isTTY) {
      return false;
    }

    // eslint-disable-next-line @typescript-eslint/no-unused-expressions
    stdin.readable;
    return true;
  } catch (error) {
    logger.debug('HOOK', 'stdin not available (expected for some runtimes)', { error: error instanceof Error ? error.message : String(error) });
    return false;
  }
}

function tryParseJson(input: string): { success: true; value: unknown } | { success: false } {
  const trimmed = input.trim();
  if (!trimmed) {
    return { success: false };
  }

  try {
    const value = JSON.parse(trimmed);
    return { success: true, value };
  } catch (error) {
    logger.debug('HOOK', 'JSON parse attempt incomplete', { error: error instanceof Error ? error.message : String(error) });
    return { success: false };
  }
}

// A complete JSON object or array ends in `}` or `]` (before trailing
// whitespace). Checking that first keeps the early parse in onData from
// re-parsing the whole buffer on every chunk: a multi-MiB tool result
// arrives in many chunks, and parsing all of it each time is quadratic.
// Same gate as the launcher's collectStdin (src/launcher/claude-mem-launcher.ts).
function mayBeCompleteJson(input: string): boolean {
  for (let i = input.length - 1; i >= 0; i--) {
    const char = input[i];
    if (char === ' ' || char === '\n' || char === '\r' || char === '\t') continue;
    return char === '}' || char === ']';
  }
  return false;
}

export const SAFETY_TIMEOUT_MS = 30000;

export interface ReadJsonFromStdinOptions {
  safetyTimeoutMs?: number;
  stdin?: Readable;
  /** Refuse accumulated input past this many UTF-16 code units. Defaults to the worker JSON body limit. */
  maxBytes?: number;
}

export async function readJsonFromStdin(options: ReadJsonFromStdinOptions = {}): Promise<unknown> {
  let stdin: Readable;
  try { stdin = options.stdin ?? process.stdin; } catch { return undefined; }
  if (!isStdinAvailable(stdin)) {
    return undefined;
  }

  const safetyTimeoutMs = options.safetyTimeoutMs ?? SAFETY_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? WORKER_JSON_BODY_LIMIT_BYTES;

  return new Promise((resolve, reject) => {
    let input = '';
    let resolved = false;

    const cleanup = () => {
      try {
        stdin.removeListener('data', onData);
        stdin.removeListener('end', onEnd);
        stdin.removeListener('error', onError);
      } catch {
        // Ignore cleanup errors
      }
    };

    const resolveWith = (value: unknown) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(safetyTimeoutId);
      cleanup();
      resolve(value);
    };

    const rejectWith = (error: Error) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(safetyTimeoutId);
      cleanup();
      reject(error);
    };

    const tryResolveWithJson = () => {
      const result = tryParseJson(input);
      if (result.success) {
        resolveWith(result.value);
        return true;
      }
      return false;
    };

    const safetyTimeoutId = setTimeout(() => {
      if (!resolved) {
        if (!tryResolveWithJson()) {
          if (input.trim()) {
            rejectWith(new Error(`Incomplete JSON after ${safetyTimeoutMs}ms: ${input.slice(0, 100)}...`));
          } else {
            resolveWith(undefined);
          }
        }
      }
    }, safetyTimeoutMs);

    const onData = (chunk: Buffer | string) => {
      input += chunk;
      if (input.length > maxBytes) {
        // Past the worker's own JSON body limit nothing downstream can ingest
        // this payload; stop buffering instead of growing without bound until
        // the safety timeout (or OOM) decides.
        rejectWith(new Error(`Hook stdin exceeds the ${maxBytes} byte cap`));
        return;
      }

      // EOF and the safety timeout still parse whatever arrived, so other
      // JSON values are read as before; only the early resolve is gated.
      if (mayBeCompleteJson(input)) tryResolveWithJson();
    };

    const onEnd = () => {
      if (!resolved) {
        if (!tryResolveWithJson()) {
          if (input.trim()) {
            rejectWith(new Error(`Malformed JSON at stdin EOF: ${input.slice(0, 100)}...`));
          } else {
            resolveWith(undefined);
          }
        }
      }
    };

    const onError = () => {
      if (!resolved) {
        resolveWith(undefined);
      }
    };

    try {
      stdin.setEncoding('utf8');
      stdin.on('data', onData);
      stdin.on('end', onEnd);
      stdin.on('error', onError);
    } catch (error) {
      logger.debug('HOOK', 'Failed to attach stdin listeners', { error: error instanceof Error ? error.message : String(error) });
      resolved = true;
      clearTimeout(safetyTimeoutId);
      cleanup();
      resolve(undefined);
    }
  });
}
