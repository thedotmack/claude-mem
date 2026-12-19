// A grant covers one GitHub run or one Vercel project preview lookup. No
// link or request id is a capability. The nonce never leaves this stdio server except
// on authenticated requests to the CMEM service that owns the decision.
import { randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify, isDeepStrictEqual } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { readSseEvents } from '../shared/sse-reader.js';
import { readCappedBodyText } from '../shared/capped-error-body.js';
import { CANONICAL_CLOUD_SYNC_HUB_URL, SettingsDefaultsManager } from '../shared/SettingsDefaultsManager.js';
import { isCloudSyncConfigured, normalizeCloudSyncHubUrl } from '../shared/cloud-sync-hub-url.js';
import { USER_SETTINGS_PATH } from '../shared/paths.js';
import { mcpTextResult } from './mcp-text-format.js';
import { findPreview, vercelSlug, vercelUser } from './cookie-jar-vercel.js';

const ORIGIN = 'https://cmem.ai';
const minutes = z.literal([15, 60, 240]);
const purpose = z.string().trim().min(1).max(180).regex(/^[^\p{Cc}\p{Cf}\u2028\u2029]+$/u);
const REQUEST = z.strictObject({
  repo: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/(?!\.{1,2}$)[a-zA-Z0-9_.-]{1,100}$/),
  runId: z.string().regex(/^[1-9][0-9]{0,17}$/),
  purpose, minutes,
});
const slug = z.string().regex(vercelSlug);
const PREVIEW = z.strictObject({ team: slug, project: slug, purpose, minutes });
const previewResult = z.strictObject({
  url: z.string().regex(/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.vercel\.app$/).nullable(),
});
const READ = z.strictObject({ id: z.uuidv4(), waitSeconds: z.int().min(0).max(86_400).optional() });
const login = z.string().regex(/^[a-zA-Z0-9-]{1,39}$/);
const agentName = z.string().regex(/^[ -~]{1,64}$/);
const terms = z.union([
  REQUEST.extend({ githubUser: login, agent: agentName }),
  PREVIEW.extend({ provider: z.literal('vercel'), vercelUser: slug, agent: agentName }),
]);

// CMEM Cloud is the sole writer: pending → approved → revoked
//                                    ↘ denied     ↘ expired (or pending → expired)
const states = ['pending', 'approved', 'denied', 'revoked', 'expired'] as const;
const words: Record<typeof states[number], string> = {
  pending: 'Waiting for your phone approval. Return to this same request on this connection.',
  approved: 'The owner approved this read-only request.',
  denied: 'The owner declined this request.',
  revoked: 'The owner revoked access.',
  expired: 'The approval window has ended.',
};
const decision = z.strictObject({
  id: z.uuidv4(), terms, state: z.enum(states), createdAt: z.int().nonnegative(),
  expiresAt: z.int().positive(), reads: z.int().nonnegative(), lastReadAt: z.int().nonnegative().nullable(),
  grantedMinutes: minutes.optional(), result: previewResult.optional(),
});
type Decision = z.infer<typeof decision>;
type Local = {
  id: string; nonce: string; owner: string; terms: Decision['terms']; retainUntil: number;
  approvedUntil?: number; publishing?: Promise<Decision>;
};
type Dependencies = {
  credentials: () => { token: string; userId: string } | null;
  worker: () => boolean;
  agent: () => string;
  fetch: (url: string, options: RequestInit) => Promise<Response>;
  github: (path: string, signal?: AbortSignal) => Promise<unknown>;
  vercelUser: typeof vercelUser;
  findPreview: typeof findPreview;
};

// Only these messages may cross the MCP boundary. In particular never surface
// subprocess stderr, fetch errors, response bodies or echoed request data.
class Refusal extends Error {}
function summary(d: Decision) {
  return {
    id: d.id, state: d.state, expiresAt: d.expiresAt, message: words[d.state],
    link: ORIGIN + '/cookie-jar?request=' + d.id,
  };
}

function cloudAccount() {
  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true });
  if (!isCloudSyncConfigured(settings) ||
      normalizeCloudSyncHubUrl(settings.CLAUDE_MEM_CLOUD_SYNC_HUB_URL) !== CANONICAL_CLOUD_SYNC_HUB_URL) return null;
  return { userId: settings.CLAUDE_MEM_CLOUD_SYNC_USER_ID.trim(), token: settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN.trim() };
}

const runGh = promisify(execFile);
async function github(path: string, signal?: AbortSignal) {
  const { stdout } = await runGh('gh', ['api', '--hostname', 'github.com', '--method', 'GET', path], {
    encoding: 'utf8', timeout: 8_000, maxBuffer: 512 * 1024, signal, windowsHide: true,
    env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' },
  });
  return JSON.parse(stdout);
}

export function createCookieJar(deps: Dependencies) {
  const active = new Map<string, Local>();
  let opening = 0;
  function account(owner?: string) {
    if (!deps.worker()) throw new Refusal('Cookie Jar needs the local Claude-Mem worker.');
    const auth = deps.credentials();
    if (!auth?.userId || !auth.token || (owner && auth.userId !== owner)) {
      throw new Refusal('Connect the original CMEM Cloud Sync account before continuing.');
    }
    return auth;
  }
  async function who(signal?: AbortSignal) {
    try { return z.object({ login }).parse(await deps.github('user', signal)).login; }
    catch { throw new Refusal('Check that GitHub CLI is installed and signed in to github.com.'); }
  }
  async function vercelAccount(signal?: AbortSignal) {
    try { return slug.parse(await deps.vercelUser(signal)); }
    catch { throw new Refusal('Check that Vercel CLI is installed and signed in on this computer.'); }
  }
  async function cloud(item: Local, route: 'agent' | 'events', signal: AbortSignal, body?: string) {
    const auth = account(item.owner);
    signal.throwIfAborted();
    const response = await deps.fetch(ORIGIN + '/api/cookie-jar/' + route, {
      method: body ? 'POST' : 'GET', body, signal, redirect: 'error', cache: 'no-store', credentials: 'omit',
      headers: { Authorization: 'Bearer ' + auth.token, 'X-User-Id': auth.userId,
        ...(body ? { 'Content-Type': 'application/json' } : { Accept: 'text/event-stream' }) },
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 401) throw new Refusal('Reconnect your CMEM Cloud account.');
      if (response.status === 403) throw new Refusal('This account has no Cloud Sync access.');
      if (response.status === 429) throw new Refusal('Too many requests. Try again later.');
      throw new Refusal('CMEM Cloud could not verify this request. No result was shared.');
    }
    return response;
  }

  async function post(item: Local, op: 'request' | 'status' | 'use' | 'receipt', signal?: AbortSignal,
      result?: z.infer<typeof previewResult>) {
    const timeout = AbortSignal.timeout(8_000);
    const response = await cloud(item, 'agent', signal ? AbortSignal.any([signal, timeout]) : timeout,
      JSON.stringify({ op, id: item.id, nonce: item.nonce, result, terms: op === 'request' ? item.terms : undefined }));
    const d = decision.parse(JSON.parse(await readCappedBodyText(response, 8_192)));
    account(item.owner);
    if (d.id !== item.id || !isDeepStrictEqual(d.terms, item.terms)) throw new Refusal('The request terms changed.');
    if (d.result && !('provider' in item.terms)) throw new Refusal('Unexpected result for this service.');
    if ((d.state === 'approved' || d.state === 'pending') && d.expiresAt <= Date.now()) d.state = 'expired';
    if (d.state === 'approved') {
      // A second read cannot extend an existing grant. Before the first
      // approval allow a small amount of local clock skew.
      const granted = d.grantedMinutes ?? item.terms.minutes;
      const until = Math.min(item.approvedUntil ?? Infinity, Date.now() + granted * 60_000 + 30_000);
      if (granted > item.terms.minutes || d.expiresAt > until) throw new Refusal('The approved duration exceeds the requested window.');
      item.approvedUntil = d.expiresAt;
      item.retainUntil = d.expiresAt;
    } else if (d.state === 'pending') {
      // An approval in the last minute of the pending window may still be
      // valid when the same client next opens the request.
      item.retainUntil = d.expiresAt + item.terms.minutes * 60_000;
    }
    if (d.state !== 'pending' && d.state !== 'approved') active.delete(item.id);
    return d;
  }

  async function request(args: unknown, signal?: AbortSignal) {
    const input = REQUEST.safeParse(args);
    if (!input.success) throw new Refusal('Specify owner/repo, a numeric runId string, a short purpose and 15, 60 or 240 minutes.');
    return open(async agent => ({ ...input.data, githubUser: await who(signal), agent }), signal);
  }

  async function preview(args: unknown, signal?: AbortSignal) {
    const input = PREVIEW.safeParse(args);
    if (!input.success) throw new Refusal('Specify a Vercel team, project, short purpose and 15, 60 or 240 minutes.');
    return open(async agent => ({
      ...input.data, provider: 'vercel', vercelUser: await vercelAccount(signal), agent,
    }), signal);
  }

  async function open(identify: (agent: string) => Promise<Decision['terms']>, signal?: AbortSignal) {
    const { userId } = account();
    const agent = deps.agent().replace(/[^ -~]/g, '?').slice(0, 64).trim() || 'MCP client';
    if (opening >= 64) throw new Refusal('Too many simultaneous requests on this connection.');
    opening++;
    let scope: Decision['terms'];
    try { scope = await identify(agent); }
    finally { opening--; }
    account(userId);
    signal?.throwIfAborted();
    for (const [id, bound] of active) {
      if (bound.retainUntil <= Date.now()) active.delete(id);
      else if (bound.owner === userId && isDeepStrictEqual(bound.terms, scope)) {
        // Coalesce parallel opens, then check the authoritative decision again.
        // A rejection or revocation must never cause an automatic new request.
        if (bound.publishing) await bound.publishing;
        return summary(await post(bound, 'status', signal));
      }
    }
    if (active.size >= 64) throw new Refusal('Too many open requests on this connection.');
    const item: Local = { id: randomUUID(), nonce: randomBytes(32).toString('base64url'), owner: userId,
      terms: scope, retainUntil: Date.now() + 86_400_000 };
    active.set(item.id, item);
    item.publishing = publish(item, signal);
    try { return summary(await item.publishing); }
    finally { delete item.publishing; }
  }

  async function publish(item: Local, signal?: AbortSignal) {
    try {
      try { return await post(item, 'request', signal); }
      catch (err) {
        // A lost response may follow a durable write. The idempotent publish
        // must use exactly the same terms and connection nonce on retry.
        if (err instanceof Refusal || signal?.aborted) throw err;
        return await post(item, 'request', signal);
      }
    } catch (err) {
      if (err instanceof Refusal || signal?.aborted) {
        active.delete(item.id);
        throw err;
      }
      // The server may have accepted either request. Keep the local binding.
      throw new Refusal('Publish unconfirmed. Check cookie_jar_read on this connection with ID ' + item.id);
    }
  }

  // Subscribe before catch-up. Push data conveys no permission. A closed
  // stream is re-opened with backoff only during this bounded MCP wait.
  async function wait(item: Local, current: Decision, seconds: number, cancel?: AbortSignal) {
    const timeout = AbortSignal.timeout(Math.min(seconds * 1000, Math.max(1, current.expiresAt - Date.now())));
    const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
    let backoff = 500;
    while (!signal.aborted) {
      try {
        const response = await cloud(item, 'events', signal);
        if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
          await response.body?.cancel();
          throw new Refusal('CMEM Cloud could not open the live decision stream.');
        }
        for await (const event of readSseEvents(response.body, { maxEventBytes: 2_048 })) {
          if (event.event !== 'ready' && event.event !== 'change') continue;
          current = await post(item, 'status', signal);
          if (current.state !== 'pending') return current;
        }
      } catch (err) {
        if (err instanceof Refusal) throw err;
        if (signal.aborted) break;
      }
      await delay(backoff, undefined, { signal }).catch(() => {});
      backoff = Math.min(5_000, backoff * 2);
    }
    cancel?.throwIfAborted();
    if (current.expiresAt <= Date.now()) return post(item, 'status', cancel);
    return current;
  }

  async function read(args: unknown, signal?: AbortSignal) {
    const input = READ.safeParse(args);
    const item = input.success && active.get(input.data.id);
    if (!input.success || !item) throw new Refusal('Use the original request ID on its original MCP connection.');
    let d = await post(item, 'status', signal);
    const seconds = input.data.waitSeconds ?? 0;
    if (d.state === 'pending' && seconds) d = await wait(item, d, seconds, signal);
    if (d.state !== 'approved') return summary(d);
    const scope = item.terms;
    const sameUser = async () => {
      if ('provider' in scope) {
        if (await vercelAccount(signal) !== scope.vercelUser) throw new Refusal('The active Vercel account changed. Open a new request.');
      } else if (await who(signal) !== scope.githubUser) throw new Refusal('The active GitHub account changed. Open a new request.');
    };
    await sameUser();
    d = await post(item, 'use', signal);
    if (d.state !== 'approved') return summary(d);
    signal?.throwIfAborted();
    if ('provider' in scope) {
      const preview = previewResult.parse(await deps.findPreview(scope.team, scope.project, signal)
        .catch(() => { throw new Refusal('Vercel could not list previews. Check the selected team, project and account.'); }));
      await sameUser();
      const receipt = await post(item, 'receipt', signal, preview);
      if (receipt.state !== 'approved') return summary(receipt);
      if (receipt.reads <= d.reads || !receipt.lastReadAt || receipt.result?.url !== preview.url) {
        throw new Refusal('CMEM Cloud did not confirm the preview result.');
      }
      return { ...summary(receipt), preview };
    }
    const { repo, runId } = scope;
    const data = await deps.github('repos/' + repo + '/actions/runs/' + runId, signal)
      .catch(() => { throw new Refusal('GitHub could not read this run. Check its ID and the approved account’s Actions access.'); });
    await sameUser();
    const run = z.object({
      id: z.union([z.int(), z.string()]), repository: z.object({ full_name: z.string() }),
      status: z.string().regex(/^[a-z_]{1,32}$/), conclusion: z.string().regex(/^[a-z_]{1,32}$/).nullable(),
    }).parse(data);
    if (String(run.id) !== runId || run.repository.full_name.toLowerCase() !== repo.toLowerCase()) {
      throw new Refusal('GitHub returned a different run or repository.');
    }
    const receipt = await post(item, 'receipt', signal);
    if (receipt.state !== 'approved') return summary(receipt);
    if (receipt.reads <= d.reads || !receipt.lastReadAt) throw new Refusal('CMEM Cloud did not confirm the read.');
    return { ...summary(receipt), run: { status: run.status, conclusion: run.conclusion } };
  }
  return { request, preview, read };
}

export function cookieJarTools(agent: Dependencies['agent'], worker: Dependencies['worker']) {
  const jar = createCookieJar({ agent, worker, credentials: cloudAccount, fetch: globalThis.fetch, github, vercelUser, findPreview });
  function handler(action: typeof jar.read | typeof jar.request) {
    return async (args: unknown, signal?: AbortSignal) => {
      try { return mcpTextResult(JSON.stringify(await action(args, signal))); }
      catch (err) {
        return mcpTextResult(err instanceof Refusal ? err.message : 'Cookie Jar could not verify the operation. No result was shared.', true);
      }
    };
  }
  return [
    { name: 'cookie_jar_request', description: 'Ask the owner on cmem.ai to approve repeated status reads of one GitHub Actions run. Share the returned phone link, then use cookie_jar_read on this same connection. Keep the purpose free of secrets.',
      inputSchema: z.toJSONSchema(REQUEST), handler: handler(jar.request) },
    { name: 'cookie_jar_preview', description: 'Find the newest ready Vercel preview for a team and project through a phone-approved read. Share the returned cmem.ai link if pending, then call cookie_jar_read with the returned ID and waitSeconds on this connection. Identical requests reuse the existing pass. Keep the purpose free of secrets.',
      inputSchema: z.toJSONSchema(PREVIEW), handler: handler(jar.preview) },
    { name: 'cookie_jar_read', description: 'Read the approved GitHub run status or Vercel preview URL (null if none is ready), or return the decision. Optionally wait for push for up to 86400 seconds if the host keeps calls open. A pending decision can be resumed with this ID on this same connection.',
      inputSchema: z.toJSONSchema(READ), handler: handler(jar.read) },
  ];
}
