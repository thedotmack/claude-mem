// SPDX-License-Identifier: Apache-2.0
/**
 * `npx claude-mem top-of-mind import <path> [--off]`: import a how-to graph
 * file (docs/architecture/top-of-mind.md) into this machine's top of mind,
 * through the running worker. It names no graph and holds no default path:
 * it reads only the file it is given. Running it twice writes nothing the
 * second time; --off turns off what that graph added.
 */
import { readFileSync } from 'node:fs';
import { parseJsonWithBom } from '../../shared/atomic-json.js';
import { getWorkerApiRequestTimeoutMs, getWorkerBaseUrl, withWorkerAuth } from '../../shared/worker-utils.js';

const USAGE = 'Usage: npx claude-mem top-of-mind import <path to graph.json> [--off]';

export interface TopOfMindCommandIo {
  readFile?: (path: string) => string;
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
  error?: (line: string) => void;
  baseUrl?: string;
}

/** Runs the command; returns the exit code. */
export async function runTopOfMindCommand(args: string[], io: TopOfMindCommandIo = {}): Promise<number> {
  const log = io.log ?? ((line: string) => console.log(line));
  const error = io.error ?? ((line: string) => console.error(line));
  const [verb, ...rest] = args;
  const off = rest.includes('--off');
  const paths = rest.filter(arg => arg !== '--off');
  if (verb !== 'import' || paths.length !== 1 || rest.some(arg => arg.startsWith('--') && arg !== '--off')) {
    error(USAGE);
    return 1;
  }
  let graph: unknown;
  try {
    graph = parseJsonWithBom((io.readFile ?? ((path: string) => readFileSync(path, 'utf8')))(paths[0]));
  } catch (cause) {
    error(`Could not read a graph from ${paths[0]}: ${cause instanceof Error ? cause.message : String(cause)}. Nothing was written.`);
    return 1;
  }
  const url = `${io.baseUrl ?? getWorkerBaseUrl()}/api/top-of-mind/import`;
  let response: Response;
  try {
    response = await (io.fetchImpl ?? fetch)(url, {
      ...withWorkerAuth({ method: 'POST', headers: { 'Content-Type': 'application/json' } }),
      body: JSON.stringify({ graph, ...(off ? { off: true } : {}) }),
      signal: AbortSignal.timeout(getWorkerApiRequestTimeoutMs()),
    });
  } catch (cause) {
    error(`The Claude-Mem worker did not answer (${cause instanceof Error ? cause.message : String(cause)}). Start it with npx claude-mem start, then run this again.`);
    return 1;
  }
  const body = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok || !body) {
    error(`Not imported: ${typeof body?.error === 'string' ? body.error : `the worker answered ${response.status}`}.`);
    return 1;
  }
  if (off) {
    log(`Turned off ${body.turnedOff} item(s) from ${body.graph} v${body.version}. Nothing was deleted; import again to turn them back on.`);
  } else {
    log(`Imported ${body.graph} v${body.version}: ${body.added} added, ${body.updated} updated, ${body.unchanged} unchanged.`);
  }
  return 0;
}
