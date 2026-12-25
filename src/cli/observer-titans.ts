// SPDX-License-Identifier: Apache-2.0

import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { paths } from '../shared/paths.js';
import { SettingsDefaultsManager } from '../shared/SettingsDefaultsManager.js';
import { loadDocument } from '../shared/settings-document.js';
import { localApiTokenHeadersFor } from '../shared/local-api-token.js';
import { formatHostForUrl, normalizeWorkerBaseUrl } from '../shared/worker-url.js';
import { HARD_CAP_RECOVERY_MAX_PAID_SENDS } from '../services/sqlite/observer-coverage.js';
import { backfillOptions, titansBackfillEnabled } from '../services/history-import/titans-backfill.js';
import type { ObserverCommandDeps } from './observer-gaps.js';

const HELP = `Usage: claude-mem observer backfill-titans [--apply [--model NAME | --max-paid-sends N] [--limit N]]
Preview counts for historical user and assistant exchanges across all local projects without inference.
--apply saves TITANS observations using a locally installed Ollama model. Use --model to select one.
--apply --max-paid-sends N sends historical user and assistant words to your configured observer
provider and may incur charges. The cap is 1 to ${HARD_CAP_RECOVERY_MAX_PAID_SENDS} sends per run. Long turns can use several sends.
--limit N stops after N completed turns. Saved observations follow your Cloud Sync settings.
Requires a running local worker. Progress goes to stderr and the final JSON report goes to stdout.`;

class CliError extends Error {}

function options(args: string[]) {
  try {
    const { values, tokens } = parseArgs({ args, tokens: true, options: {
      apply: { type: 'boolean' }, model: { type: 'string' }, 'max-paid-sends': { type: 'string' }, limit: { type: 'string' },
    } });
    const names = tokens.filter(t => t.kind === 'option').map(t => t.name);
    if (names.length !== new Set(names).size) throw new Error();
    const integer = (s?: string) => s === undefined ? undefined : /^\d+$/.test(s) ? Number(s) : NaN;
    return backfillOptions.parse({
      apply: values.apply ?? false, model: values.model,
      maxPaidSends: integer(values['max-paid-sends']), limit: integer(values.limit),
    });
  } catch {
    throw new CliError(HELP);
  }
}

function endpoint(deps: ObserverCommandDeps) {
  const path = deps.settingsPath ?? paths.settings();
  if (loadDocument(path).error) throw new CliError('Unreadable local settings.');
  const settings = SettingsDefaultsManager.loadFromFile(path, true, { readOnly: true });
  if (!titansBackfillEnabled(settings)) {
    throw new CliError('TITANS backfill requires local worker mode with memory, transcript, archive and conversation capture enabled.');
  }
  const localOrigin = `http://${formatHostForUrl(settings.CLAUDE_MEM_WORKER_HOST)}:${settings.CLAUDE_MEM_WORKER_PORT}`;
  const base = deps.workerBaseUrl ?? localOrigin;
  const url = new URL(normalizeWorkerBaseUrl(base));
  // Match the recovery route's Host allowlist even when passed an explicit worker URL.
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.pathname !== '/') {
    throw new CliError('TITANS backfill requires a loopback worker.');
  }
  url.pathname = '/api/observer/backfill-titans';
  const fileSettings = SettingsDefaultsManager.loadFromFile(path, false, { readOnly: true });
  let normalizedLocalOrigin = localOrigin;
  try {
    normalizedLocalOrigin = new URL(localOrigin).origin;
  } catch {
    // Invalid configured host/port cannot match the validated loopback url.origin.
  }
  const authHeaders = localApiTokenHeadersFor({
    token: fileSettings.CLAUDE_MEM_LOCAL_API_TOKEN,
    workerOrigin: url.origin,
    localOrigin: normalizedLocalOrigin,
    configuredHost: settings.CLAUDE_MEM_WORKER_HOST,
    remoteTokenHost: '',
  });
  return { url, authHeaders };
}

const event = z.union([
  z.object({ progress: z.record(z.string(), z.unknown()) }).strict(),
  z.object({ result: z.object({ failed: z.number().int().nonnegative(), stopped: z.boolean().optional() }).passthrough() }).strict(),
  z.object({ error: z.string() }).strict(),
]);

async function stream(url: URL, body: string, authHeaders: Record<string, string>) {
  // One direct connection. Never proxy, follow a redirect or retry a possible paid request.
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = send(url, { method: 'POST', agent: false, headers: {
      'Content-Type': 'application/json', Accept: 'application/x-ndjson', ...authHeaders,
    } }, resolve);
    req.once('error', reject);
    req.end(body);
  });
  if (response.statusCode !== 200 || response.headers['content-type']?.split(';')[0] !== 'application/x-ndjson') {
    response.destroy();
    throw new CliError(`TITANS backfill rejected (HTTP ${response.statusCode}). Check the local worker version and settings.`);
  }
  let result: { failed: number; stopped?: boolean } | undefined;
  function consume(line: string) {
    if (!line.trim()) return;
    if (result) throw new CliError('Unexpected data after the TITANS report.');
    const message = event.parse(JSON.parse(line));
    if ('error' in message) throw new CliError(message.error);
    if ('progress' in message) process.stderr.write(JSON.stringify(message.progress) + '\n');
    else result = message.result;
  }
  let pending = '';
  for await (const chunk of response.setEncoding('utf8')) {
    const lines = (pending + chunk).split('\n');
    pending = lines.pop()!;
    for (const line of lines) consume(line);
  }
  consume(pending);
  if (!result) throw new CliError('TITANS backfill ended without a report.');
  return result;
}

export async function runObserverTitans(args: string[], deps: ObserverCommandDeps = {}): Promise<number> {
  if (args.includes('--help') || args.includes('-h')) { process.stdout.write(HELP + '\n'); return 0; }
  try {
    const input = options(args);
    const { url, authHeaders } = endpoint(deps);
    const result = await stream(url, JSON.stringify(input), authHeaders);
    process.stdout.write(JSON.stringify(result) + '\n');
    return result.failed || result.stopped ? 2 : 0;
  } catch (error) {
    process.stderr.write((error instanceof CliError ? error.message : 'TITANS backfill could not complete. Check the local worker.') + '\n');
    return 1;
  }
}
