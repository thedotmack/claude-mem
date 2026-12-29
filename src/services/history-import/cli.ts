import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { loadDocument } from '../../shared/settings-document.js';
import { getWorkerBaseUrl, getWorkerSettingsPath, workerHttpRequest } from '../../shared/worker-utils.js';
import { isLoopbackHostname } from '../../shared/worker-url.js';
import { ChatImportError, IMPORT_HELP, parseImportArgs, readImportHistory, summarizeHistory, type ImportRequest } from './import-apply.js';

export interface ChatImportDeps {
  cwd?: string;
  settingsPath?: string;
  /** The settings file the worker URL comes from (getWorkerSettingsPath), when it differs from settingsPath. */
  workerSettingsPath?: string;
  request?: typeof workerHttpRequest;
  resolveWorkerBaseUrl?: () => string;
  print?: (line: string) => void;
}

/** One NDJSON event from the worker's import route. */
type ImportEvent = { line: string } | { result: { exitCode: number } } | { error: string };

/** Sends an applied import to this machine's worker, which runs it on the configured observer. */
async function applyInWorker(request: ImportRequest, deps: ChatImportDeps, print: (line: string) => void): Promise<number> {
  const { request: send = workerHttpRequest, resolveWorkerBaseUrl = getWorkerBaseUrl, settingsPath = USER_SETTINGS_PATH } = deps;
  // The chats and the checkout path never leave this machine. Both settings files count:
  // the request goes to the URL in the worker's own settings file.
  const remote = [...new Set([settingsPath, deps.workerSettingsPath ?? getWorkerSettingsPath()])].some(file => {
    const settings = SettingsDefaultsManager.loadFromFile(file, true, { readOnly: true });
    return settings.CLAUDE_MEM_RUNTIME !== 'worker' || settings.CLAUDE_MEM_WORKER_URL.trim() !== '';
  });
  let host = '';
  try { host = new URL(resolveWorkerBaseUrl()).hostname; } catch { /* refused below */ }
  if (remote || !isLoopbackHostname(host)) {
    throw new ChatImportError('Historical import writes to a local SQLite worker. Run this command on the machine holding the local database.');
  }
  const response = await send('/api/observer/import-chats', {
    // No timeout: a long import streams a line per step, and a possible paid request is never retried.
    method: 'POST', redirect: 'error', timeoutMs: 0,
    headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
    body: JSON.stringify(request),
  });
  if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== 'application/x-ndjson' || !response.body) {
    const body = await response.json().catch(() => null) as { error?: unknown } | null;
    throw new ChatImportError(typeof body?.error === 'string' ? body.error
      : 'The local worker could not import the chats. Check that the Claude-Mem worker is running and up to date.');
  }
  let exitCode: number | undefined;
  const consume = (text: string) => {
    if (!text.trim()) return;
    if (exitCode !== undefined) throw new ChatImportError('Unexpected data after the import report.');
    let event: ImportEvent;
    try { event = JSON.parse(text) as ImportEvent; } catch { throw new ChatImportError('The local worker sent an unreadable import report.'); }
    if ('error' in event && typeof event.error === 'string') throw new ChatImportError(event.error);
    if ('line' in event && typeof event.line === 'string') print(event.line);
    else if ('result' in event && Number.isSafeInteger(event.result?.exitCode)) exitCode = event.result.exitCode;
    else throw new ChatImportError('The local worker sent an unreadable import report.');
  };
  const decoder = new TextDecoder();
  let pending = '';
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    const lines = (pending + decoder.decode(chunk, { stream: true })).split('\n');
    pending = lines.pop()!;
    for (const line of lines) consume(line);
  }
  consume(pending + decoder.decode());
  if (exitCode === undefined) throw new ChatImportError('The import ended without a report. Completed turns are kept; rerun to continue.');
  return exitCode;
}

export async function runHistoricalChatImport(args: string[], deps: ChatImportDeps = {}): Promise<void> {
  const print = deps.print ?? (line => console.log(line));
  const parsed = parseImportArgs(args);
  if (parsed.help) { print(IMPORT_HELP); return; }

  const settingsPath = deps.settingsPath ?? USER_SETTINGS_PATH;
  if (loadDocument(settingsPath).error) throw new Error('Could not read the local Claude-Mem settings.');
  const settings = SettingsDefaultsManager.loadFromFile(settingsPath, true, { readOnly: true });
  const request = { args, cwd: deps.cwd ?? process.cwd() };
  // The preview reads the chats in this process and makes no model calls.
  const { history } = await readImportHistory(request, settings);
  const { lines, turns } = summarizeHistory(history);
  for (const line of lines) print(line);
  if (!parsed.values.apply || !turns) {
    if (!parsed.values.apply) print('Preview complete. Add --apply to generate observations with your Claude-Mem observer.');
    return;
  }
  const exitCode = await applyInWorker(request, { ...deps, settingsPath }, print);
  if (exitCode) process.exitCode = exitCode;
}
