import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isLoopbackHostname } from '../../shared/worker-url.js';
import { IncompleteObserverOutputError, type ChatObserver } from './replay.js';

interface OllamaModel { name?: string; remote_model?: string; remote_host?: string }
interface ModelInfo { remote_model?: string; remote_host?: string; capabilities?: string[]; model_info?: Record<string, unknown> }

/**
 * How long one local Ollama request may stay silent before the run stops with an error.
 * Sized from stated worst cases, not measured:
 * - metadata (/api/tags, /api/show) reads the daemon's local model list with no inference,
 *   so a daemon silent for 30 seconds is hung, not busy;
 * - generation can include a cold model load (about a minute from a slow disk), evaluating a
 *   prompt of up to about 6,000 tokens and writing up to NUM_PREDICT tokens; at 5 tokens per
 *   second (a slow CPU-only machine) the output alone takes about 7 minutes, so 15 minutes
 *   leaves room for the load and the prompt.
 * Requests are not streamed, so the socket is idle for the whole generation.
 */
export const OLLAMA_TIMEOUTS_MS = { metadata: 30_000, generate: 15 * 60_000 };

/**
 * Reply budget. A valid reply is <skip/> or at most four short <observation> blocks holding a
 * passage ID and a type, under 200 tokens. The rest is room for models that reason before
 * answering. A reply cut at this limit is incomplete: the turn stays retryable, nothing is saved.
 */
const NUM_PREDICT = 2048;
/**
 * Context window requested from Ollama. The prompt caps in replay.ts (system text about 1,500
 * characters, 4 previous turns of 1,200, the current turn of 8,000, its passages, which repeat
 * at most that turn's text, and 8 remembered titles) total about 23,000 characters, about
 * 5,800 tokens at the repository's 4-characters-per-token estimate. With NUM_PREDICT that fits 8,192.
 */
const NUM_CTX = 8192;
/**
 * Memory bound on one buffered response from a misbehaving local server. Real replies are far
 * smaller: generate returns at most NUM_PREDICT tokens and /api/show is not verbose.
 */
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

/** Require a locally installed completion model. Ollama's loopback daemon can also proxy cloud models. */
export async function localChatObserver(requestedModel?: string, timeoutsMs = OLLAMA_TIMEOUTS_MS): Promise<ChatObserver> {
  const configured = process.env.OLLAMA_HOST || 'http://127.0.0.1:11434';
  const url = new URL(configured.includes('://') ? configured : 'http://' + configured);
  if (url.hostname.endsWith('.localhost') || !isLoopbackHostname(url.hostname) || !['http:', 'https:'].includes(url.protocol) ||
      url.pathname !== '/' || url.username || url.password || url.search || url.hash) {
    throw new Error('Use a loopback OLLAMA_HOST with a locally installed model to replay transcripts.');
  }

  async function request<T>(path: string, body: unknown, timeoutMs: number): Promise<T> {
    // Connect directly rather than using a Fetch implementation that can proxy loopback requests.
    // Never follow redirects: evidence belongs only to the selected local model.
    return new Promise((resolve, reject) => {
      const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
      const req = send(new URL(path, url), {
        method: body ? 'POST' : 'GET', agent: false,
        headers: body ? { 'content-type': 'application/json' } : undefined,
      }, res => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error('Local Ollama request failed (HTTP ' + res.statusCode + ').'));
          return;
        }
        const chunks: Buffer[] = [];
        let length = 0;
        res.on('error', () => reject(new Error('Local Ollama response was interrupted.')));
        res.on('data', (chunk: Buffer) => {
          length += chunk.length;
          if (length > MAX_RESPONSE_BYTES) {
            req.destroy();
            reject(new Error('Local Ollama response was too large.'));
          } else chunks.push(chunk);
        });
        res.on('end', () => {
          try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as T); }
          catch { reject(new Error('Local Ollama returned an invalid response.')); }
        });
      });
      req.setTimeout(timeoutMs, () => {
        req.destroy();
        reject(new Error(`Local Ollama did not answer ${path} within ${timeoutMs / 1000} seconds. ` +
          'Check that `ollama serve` is running, or choose a smaller installed model with --model NAME.'));
      });
      req.on('error', () => reject(new Error('Could not reach local Ollama. Start the Ollama app or run `ollama serve`, then check the installed models with `ollama list`.')));
      req.end(body ? JSON.stringify(body) : undefined);
    });
  }

  const catalog = await request<{ models: OllamaModel[] }>('/api/tags', undefined, timeoutsMs.metadata);
  const matches = (catalog.models ?? []).filter(m => typeof m.name === 'string' && !m.remote_model && !m.remote_host &&
    !m.name.includes(':cloud') && !m.name.endsWith('-cloud') &&
    (!requestedModel || m.name === requestedModel || m.name === requestedModel + ':latest'));
  for (const candidate of matches) {
    const model = candidate.name!;
    const info = await request<ModelInfo>('/api/show', {model}, timeoutsMs.metadata);
    if (info.remote_host || info.remote_model || !info.model_info?.['general.architecture'] ||
      (info.capabilities && !info.capabilities.includes('completion'))) continue;
    return {
      model,
      async observe(system, evidence, format, onUsage) {
        const result = await request<{
          response: string; done: boolean; done_reason?: string; prompt_eval_count?: number; eval_count?: number;
        }>('/api/generate', {
          model, system, prompt: evidence, stream: false, format,
          options: { temperature: 0, num_predict: NUM_PREDICT, num_ctx: NUM_CTX },
        }, timeoutsMs.generate);
        if (typeof result.response !== 'string') throw new Error('Local Ollama returned an invalid response.');
        // Ollama's own counts for this answer (prompt tokens evaluated, tokens written); a model answering from its cache reports fewer.
        const count = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : undefined;
        onUsage?.({ inputTokens: count(result.prompt_eval_count), outputTokens: count(result.eval_count) });
        if (!result.done || result.done_reason === 'length') {
          throw new IncompleteObserverOutputError('Local observer output was incomplete. This turn was not saved.');
        }
        return result.response;
      },
    };
  }
  throw new Error('No matching local Ollama chat model is installed. Use `ollama list` and --model NAME, or install a local chat model with `ollama pull NAME` and rerun.');
}
