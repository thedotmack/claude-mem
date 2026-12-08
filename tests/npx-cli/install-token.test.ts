import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { delimiter, join } from 'path';
import { type CloudSyncKeepDecision, CLOUD_SYNC_KEEP_DECISIONS, CLOUD_SYNC_KEEP_LABELS, CLOUD_SYNC_KEEP_QUESTION, cloudSyncEnvNote, cloudSyncKeptNote, CLOUD_SYNC_ENV_NOTES } from '../../src/shared/setup-funnel.js';
import { CLOUD_SYNC_OFF_SETTINGS } from '../../src/npx-cli/cmem-memory-credentials.js';
import {
  ACCOUNT_DECISIONS,
  ACCOUNT_DECISION_LABELS,
  SWITCH_ACCOUNT_HELP,
  INSTALL_TOKEN_EXCHANGE_URL,
  describeInstallerAccount,
  exchangeInstallToken,
  parseInstallToken,
  parseInstallerAccount,
  relayedWithoutToken,
  INSTALL_TOKEN_CONFIRM_MESSAGES,
  NON_INTERACTIVE_ACCOUNT_HELP,
  installTokenConfirmStep,
  installTokenLinkedHelp,
  INSTALL_TOKEN_NOT_USED,
} from '../../src/npx-cli/install/install-token.js';
import { cloudSyncSource } from '../../src/shared/setup-state.js';

const freePollOuter = { status: 200, body: { status: 'authenticated', user_id: 'user-a', email: 'a@example.com' } };
const TOKEN = `cmi_${'Ab3_-'.repeat(8)}xyz`;
const pairingId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
/** cmem.ai's exchange answer: no device code and no browser links (those come with the confirm). */
const exchangeBody = {
  pairing_id: pairingId,
  secret: 'b'.repeat(48),
  expires_in: 1800,
  poll_interval: 1,
  account: { email: 'a@example.com', team: { id: '11111111-1111-4111-8111-111111111111', name: 'Acme Platform' } },
};

/** cmem.ai's confirm answer: approved, with the browser links the exchange withheld. */
const confirmBody = {
  status: 'approved',
  entitled: false,
  authorization_url: `https://cmem.ai/login?next=${encodeURIComponent(`/api/pro/trial/claim?pairing=${pairingId}&login_only=1`)}`,
  checkout_url: `https://cmem.ai/api/pro/trial/claim?pairing=${pairingId}&trial=30`,
};

describe('parseInstallToken', () => {
  it('accepts exactly what cmem.ai mints', () => {
    expect(TOKEN).toHaveLength(47);
    expect(parseInstallToken(TOKEN)).toBe(TOKEN);
    expect(parseInstallToken(` ${TOKEN}\n`)).toBe(TOKEN);
  });
  it('rejects everything else', () => {
    for (const bad of [undefined, null, 42, '', 'cmi_', TOKEN.slice(0, -1), `${TOKEN}x`, `cmx_${TOKEN.slice(4)}`,
      `cmi_${'a'.repeat(42)}=`, `cmi_${'a'.repeat(42)}/`, [TOKEN], { token: TOKEN }]) {
      expect(parseInstallToken(bad)).toBeUndefined();
    }
  });
});

describe('--token on the install command', () => {
  const source = readFileSync(join(import.meta.dir, '../../src/npx-cli/index.ts'), 'utf8');
  const parser = source.slice(source.indexOf('function parseInstallOptions'), source.indexOf('const HELP_AWARE_COMMANDS'));
  it('is a string option that reaches InstallOptions only through parseInstallToken', () => {
    expect(parser).toMatch(/\n\s+token: \{ type: 'string' \},\n/);
    expect(parser).toMatch(/parseInstallToken\(rawToken\)/);
    expect(parser).toMatch(/\n\s+installToken,\n/);
  });
  it('never prints the value it refuses', () => {
    const refusal = parser.slice(parser.indexOf('if (rawToken !== undefined && !installToken)'));
    expect(refusal.slice(0, refusal.indexOf('process.exit(1)'))).not.toMatch(/rawToken\}|\+ rawToken|installToken\}/);
  });
});

describe('the install command without --token', () => {
  it('only exchanges a token when one was given', () => {
    const install = readFileSync(join(import.meta.dir, '../../src/npx-cli/commands/install.ts'), 'utf8');
    const calls = install.match(/await connectWithInstallToken\(/g) ?? [];
    expect(calls).toHaveLength(1);
    expect(install).toMatch(/if \(options\.installToken\) \{\n(\s+(\/\/.*|if \(browserSetup\) prepareInstallTokenSetupFlowId\(\);)\n)*\s+const outcome = await connectWithInstallToken\(/);
    // The browser sign-in is untouched apart from the held token pairing it hands out once.
    expect(install).toMatch(/const tokenPairing = heldInstallTokenPairing\(\);\n\s+if \(tokenPairing\) \{\n\s+installTokenPairing = null;\n\s+return tokenPairing;/);
  });
});

describe('parseInstallerAccount', () => {
  it('reads the email and team, as one plain line each', () => {
    expect(parseInstallerAccount(exchangeBody.account)).toEqual(exchangeBody.account);
    expect(parseInstallerAccount({ email: 'a@example.com', team: null })).toEqual({ email: 'a@example.com', team: null });
    expect(parseInstallerAccount({ email: 'a@exa‮mple.com\n', team: { id: 't', name: 'Ev<il>\u0007' } }))
      .toEqual({ email: 'a@example.com', team: { id: 't', name: 'Ev&lt;il&gt;' } });
  });
  it('refuses a body without an email', () => {
    for (const bad of [null, {}, { email: '' }, { email: 'nobody' }, { email: 3 }]) expect(parseInstallerAccount(bad)).toBeNull();
  });
  it('describes the account the way the installer shows it', () => {
    expect(describeInstallerAccount(exchangeBody.account)).toBe('a@example.com (TeamBrain team: Acme Platform)');
    expect(describeInstallerAccount({ email: 'a@example.com', team: null })).toBe('a@example.com');
    expect(Object.keys(ACCOUNT_DECISION_LABELS).sort()).toEqual(['cancel', 'connect', 'switch']);
  });
});

describe('exchangeInstallToken', () => {
  let realFetch: typeof fetch;
  let calls: { url: string; init?: RequestInit }[];
  let answer: () => Response | Promise<Response>;
  beforeEach(() => {
    realFetch = globalThis.fetch;
    calls = [];
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return answer();
    }) as typeof fetch;
  });
  afterEach(() => { globalThis.fetch = realFetch; });

  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  it('sends the token only in the POST body', async () => {
    answer = () => json(exchangeBody);
    const result = await exchangeInstallToken({ token: TOKEN, deviceName: 'laptop', headers: { 'X-Intent-Install-Id': 'i' } });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.account).toEqual(exchangeBody.account);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(INSTALL_TOKEN_EXCHANGE_URL);
    expect(calls[0].url).not.toContain(TOKEN);
    expect(calls[0].init?.method).toBe('POST');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ token: TOKEN, device_name: 'laptop' });
    expect((calls[0].init?.headers as Record<string, string>)['X-Intent-Install-Id']).toBe('i');
  });

  it('sends the install facts with the token, which they cannot replace', async () => {
    answer = () => json(exchangeBody);
    await exchangeInstallToken({ token: TOKEN, deviceName: 'laptop', fields: {
      install_state: 'update', usage_summary: { sessions: 3 }, setup_flow_id: 'flow', token: 'other', device_name: 'other',
    } });
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      install_state: 'update', usage_summary: { sessions: 3 }, setup_flow_id: 'flow', token: TOKEN, device_name: 'laptop',
    });
  });

  it('never relays a piece of the token, even where the length cap cuts it', () => {
    // The token right at the 300-character cap: cutting first would leave a prefix that no longer matches the token.
    const cut = relayedWithoutToken(`${'x'.repeat(280)} ${TOKEN} tail`, TOKEN);
    expect(cut).not.toContain(TOKEN.slice(0, 8));
    // A token split by a zero-width character is joined back up by the cleaning, and still removed.
    const split = relayedWithoutToken(`Refused ${TOKEN.slice(0, 20)}\u200b${TOKEN.slice(20)} now`, TOKEN);
    expect(split).toBe('Refused now');
    // A message that ends in a piece of the token (8+ characters) loses it; shorter shared starts are left.
    expect(relayedWithoutToken(`Bad ${TOKEN.slice(0, 12)}`, TOKEN)).toBe('Bad');
    expect(relayedWithoutToken('Bad cmi_', TOKEN)).toBe('Bad cmi_');
    const long = `${'y'.repeat(400)}`;
    expect(relayedWithoutToken(long, TOKEN)).toHaveLength(300);
  });

  it('relays a refusal in the server words, never the token', async () => {
    answer = () => json({ status: 'refused', reason: 'used', error: `This install command was already used (${TOKEN}).` }, 410);
    const result = await exchangeInstallToken({ token: TOKEN, deviceName: 'laptop' });
    expect(result).toEqual({ ok: false, message: 'This install command was already used ().' });
  });

  it('names expired, wrong-account and invalid refusals as refusals', async () => {
    for (const status of [401, 409, 410]) {
      answer = () => json({}, status);
      const result = await exchangeInstallToken({ token: TOKEN, deviceName: 'laptop' });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.message).toContain('cmem.ai/connect');
      }
    }
  });

  it('treats a server with the feature off (404) as unavailable', async () => {
    answer = () => json({ error: 'Not found' }, 404);
    expect(await exchangeInstallToken({ token: TOKEN, deviceName: 'laptop' }))
      .toEqual({ ok: false, message: 'cmem.ai does not accept install commands right now.' });
  });

  it('reports network failures, timeouts and unreadable answers', async () => {
    answer = () => { throw new TypeError('fetch failed'); };
    expect((await exchangeInstallToken({ token: TOKEN, deviceName: 'x' })) as unknown).toEqual({ ok: false, message: 'Could not reach cmem.ai.' });
    answer = () => new Promise<Response>(() => {});
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    })) as typeof fetch;
    expect((await exchangeInstallToken({ token: TOKEN, deviceName: 'x', timeoutMs: 10 })) as unknown).toEqual({ ok: false, message: 'cmem.ai did not answer in time.' });
    globalThis.fetch = (async () => json({ ...exchangeBody, account: null })) as typeof fetch;
    expect((await exchangeInstallToken({ token: TOKEN, deviceName: 'x' })) as unknown).toEqual({ ok: false, message: 'cmem.ai sent an answer this installer does not understand. Update claude-mem and retry.' });
  });
});

/**
 * connectWithInstallToken in a child process (no TTY, so the account is said,
 * not asked), with fetch answering for cmem.ai and a throwaway data dir.
 */
type Route = { status: number; body: unknown };
function runConnect(
  routes: { exchange: Route; poll?: Route; confirm?: Route | 'none'; offer?: Route | 'echo'; echoSetupFlow?: true },
  initialSettings?: Record<string, string>, thenChooseClaudePlan = false, interactiveAnswer?: CloudSyncKeepDecision, then = '',
  /** `account`: the --account given (default: the token's account, as cmem.ai/connect's command has it); null for none. */
  opts: { before?: string; env?: Record<string, string>; account?: string | null } = {},
) {
  const account = opts.account === undefined ? 'a@example.com' : opts.account;
  const dataDir = mkdtempSync(join(tmpdir(), 'claude-mem-install-token-'));
  try {
    if (initialSettings) writeFileSync(join(dataDir, 'settings.json'), JSON.stringify(initialSettings, null, 2));
    const script = `
      const routes = ${JSON.stringify({ confirm: { status: 200, body: confirmBody }, ...routes })};
      let confirmed = false;
      const seen = [];
      const bodies = [];
      let extra = null;
      globalThis.fetch = async (url, init) => {
        seen.push(String(url));
        // The marker line is printed, and the token must never be: record only whether it was sent.
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        if (body && body.token === ${JSON.stringify(TOKEN)}) body.token = '<the token>';
        bodies.push(body);
        const answer = (status, payload) => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
        if (String(url).endsWith('/api/installer/token/offer') && routes.offer === 'echo') {
          // cmem.ai's offer route: the claim URL for that offer, echoing the setup id it was sent.
          const query = new URLSearchParams({ pairing: body.pairing_id, ...(body.setup_flow_id ? { setup_flow_id: body.setup_flow_id } : {}), product: 'cloud_sync', offer: body.cloud_sync_offer });
          return answer(200, { checkout_url: 'https://cmem.ai/api/pro/trial/claim?' + query, cloud_sync_offer: body.cloud_sync_offer, cloud_sync_contract: body.cloud_sync_contract });
        }
        if (String(url).endsWith('/api/installer/token/confirm')) {
          if (routes.confirm === 'none') return new Response('{}', { status: 599 });
          if (routes.confirm.status === 200) confirmed = true;
          if (routes.echoSetupFlow && body.setup_flow_id && routes.confirm.body.authorization_url) {
            // A server that copies the setup id it was sent onto both claim URLs.
            const echoed = { ...routes.confirm.body };
            const login = new URL(echoed.authorization_url);
            const next = new URL(login.searchParams.get('next'), 'https://cmem.ai');
            next.searchParams.set('setup_flow_id', body.setup_flow_id);
            login.searchParams.set('next', next.pathname + next.search);
            const checkout = new URL(echoed.checkout_url);
            checkout.searchParams.set('setup_flow_id', body.setup_flow_id);
            echoed.authorization_url = login.toString();
            echoed.checkout_url = checkout.toString();
            return answer(routes.confirm.status, echoed);
          }
          return answer(routes.confirm.status, routes.confirm.body);
        }
        // cmem.ai delivers nothing to the poll of a token pairing that was never confirmed.
        if (String(url).endsWith('/api/pro/trial/poll') && body && body.pairing_id === routes.exchange.body?.pairing_id && !confirmed) {
          return answer(200, { status: 'authenticated', user_id: 'user-a' });
        }
        const route = String(url).endsWith('/api/installer/token/exchange') ? routes.exchange
          : String(url).endsWith('/api/pro/trial/poll') ? routes.poll
          : String(url).endsWith('/api/installer/token/offer') ? routes.offer : null;
        if (!route) return new Response('{}', { status: 599 });
        return answer(route.status, route.body);
      };
      ${opts.before ?? ''}
      const install = await import('./src/npx-cli/commands/install.ts');
      const { connectWithInstallToken, promptProvider, setCloudSyncKeepPromptForTests } = install;
      install.setInstallerSignupContext({ installState: 'update', webRef: 'never-sent' });
      let asked = 0;
      if (${JSON.stringify(interactiveAnswer ?? null)}) setCloudSyncKeepPromptForTests(async () => { asked++; return ${JSON.stringify(interactiveAnswer ?? null)}; });
      const outcome = await connectWithInstallToken(${JSON.stringify(TOKEN)}, 'test-version', ${JSON.stringify(account ?? undefined) ?? 'undefined'});
      if (${JSON.stringify(thenChooseClaudePlan)}) {
        // The rest of the install then picks the Claude plan (--provider claude, or At Home in the setup page).
        await promptProvider({ provider: 'claude', providerSource: 'flag' }, null, 'test-version');
      }
      ${then}
      console.log('__OUTCOME__=' + JSON.stringify({ outcome, seen, bodies, asked, extra }));
    `;
    // Keep installer browser launches inside the test, including fallback checkout.
    for (const opener of ['open', 'xdg-open']) {
      writeFileSync(join(dataDir, opener), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    }
    const result = Bun.spawnSync([process.execPath, '--eval', script], {
      cwd: process.cwd(),
      env: {
        ...process.env, CLAUDE_MEM_DATA_DIR: dataDir, CLAUDE_MEM_TELEMETRY: '0', CMEM_PRO_ORIGIN: '',
        ...opts.env, PATH: [dataDir, opts.env?.PATH ?? process.env.PATH ?? ''].join(delimiter),
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const output = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
    expect(result.exitCode, output).toBe(0);
    const marker = output.match(/__OUTCOME__=(.*)/);
    expect(marker, output).not.toBeNull();
    const settingsPath = join(dataDir, 'settings.json');
    return {
      output,
      ...(JSON.parse(marker![1]) as { outcome: string; seen: string[]; bodies: (Record<string, unknown> | null)[]; asked: number; extra: unknown }),
      settings: existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, string> : {},
    };
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
}

describe('connectWithInstallToken', () => {
  it('connects a free account with no browser and no device code, and says who it is', () => {
    const run = runConnect({
      exchange: { status: 200, body: exchangeBody },
      poll: { status: 200, body: { status: 'authenticated', user_id: 'user-a', email: 'a@example.com' } },
    });
    expect(run.outcome).toBe('connected');
    expect(run.output).toContain('Connecting as a@example.com (TeamBrain team: Acme Platform) (--account matches).');
    expect(run.output).not.toMatch(/Device code|Enter code|Open this URL/);
    expect(run.seen.map(u => new URL(u).pathname)).toEqual(['/api/installer/token/exchange', '/api/installer/token/confirm', '/api/pro/trial/poll']);
    expect(run.output).not.toContain(TOKEN);
    expect(run.settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN ?? '').toBe('');
  });

  it('saves the sync connection of an account that has one, on the first poll', () => {
    const run = runConnect({
      exchange: { status: 200, body: { ...exchangeBody, account: { email: 'a@example.com', team: null } } },
      poll: { status: 200, body: { status: 'ready', user_id: 'user-a', setup_token: 'cm_pro_tok', hub_url: 'https://sync.cmem.ai', plan: 'cloud_sync' } },
    });
    expect(run.outcome).toBe('connected');
    expect(run.output).toContain('Connected as a@example.com.');
    expect(run.settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN).toBe('cm_pro_tok');
    expect(run.settings.CLAUDE_MEM_CLOUD_SYNC_USER_ID).toBe('user-a');
    expect(run.settings.CLAUDE_MEM_PRO_PLAN).toBe('cloud_sync');
    expect(run.output).not.toContain(TOKEN);
  });

  const freePollEarly = { status: 200, body: { status: 'authenticated', user_id: 'user-a', email: 'a@example.com' } };
  const syncReady = { status: 'ready', user_id: 'user-a', setup_token: 'cm_pro_tok', hub_url: 'https://sync.cmem.ai', plan: 'cloud_sync' };
  const proReady = { status: 'ready', user_id: 'user-a', setup_token: 'cm_pro_tok', hub_url: 'https://sync.cmem.ai',
    memory_key: 'cm_pro_tok', memory_base_url: 'https://cmem.ai/api/inference/v1', memory_model: 'cmem-observer', plan: 'pro' };

  it('keeps sync when the install then picks the Claude plan', () => {
    const run = runConnect({ exchange: { status: 200, body: exchangeBody }, poll: { status: 200, body: syncReady } }, undefined, true);
    expect(run.settings.CLAUDE_MEM_PROVIDER).toBe('claude');
    expect(run.settings.CLAUDE_MEM_CLAUDE_AUTH_METHOD).toBe('subscription');
    expect(run.settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN).toBe('cm_pro_tok');
    expect(run.settings.CLAUDE_MEM_CLOUD_SYNC_USER_ID).toBe('user-a');
    expect(run.settings.CLAUDE_MEM_CLOUD_SYNC_HUB_URL).toBe('https://sync.cmem.ai');
    // Sync was connected by this same run, so it is kept without the question or the how-to-turn-off note.
    expect(run.output).toContain('Cloud Sync stays on.');
    expect(run.output).not.toContain('Disabled cloud sync');
  });

  it('does not ask "Keep Cloud Sync on?" for sync connected earlier in the same run, even in a terminal', () => {
    const run = runConnect({ exchange: { status: 200, body: exchangeBody }, poll: { status: 200, body: syncReady } }, undefined, true, 'turn-off');
    expect(run.asked).toBe(0);
    expect(run.settings.CLAUDE_MEM_PROVIDER).toBe('claude');
    expect(run.settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN).toBe('cm_pro_tok');
    expect(run.settings.CLAUDE_MEM_CLOUD_SYNC_USER_ID).toBe('user-a');
    expect(run.output).toContain('Cloud Sync stays on.');
    expect(run.output).not.toContain('turn it off any time');
  });

  it('still asks in a terminal when the token account had no sync and sync was already on', () => {
    const run = runConnect({
      exchange: { status: 200, body: exchangeBody },
      poll: { status: 200, body: { status: 'authenticated', user_id: 'user-a', email: 'a@example.com' } },
    }, { CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'earlier', CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user-a', CLAUDE_MEM_CLOUD_SYNC_HUB_URL: 'https://sync.cmem.ai' }, true, 'keep');
    expect(run.asked).toBe(1);
    expect(run.settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN).toBe('earlier');
  });

  it('a Pro account that picks the Claude plan keeps sync but no active hosted observer key', () => {
    const run = runConnect({ exchange: { status: 200, body: exchangeBody }, poll: { status: 200, body: proReady } }, undefined, true);
    expect(run.settings.CLAUDE_MEM_PROVIDER).toBe('claude');
    expect(run.settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN).toBe('cm_pro_tok');
    // The hosted CMEM key must not stay active (or staged) under the Claude plan.
    expect(run.settings.CLAUDE_MEM_OPENROUTER_API_KEY ?? '').toBe('');
    expect(run.settings.CLAUDE_MEM_OPENROUTER_BASE_URL ?? '').toBe('');
    expect(run.settings.CLAUDE_MEM_PRO_MEMORY_KEY ?? '').toBe('');
  });

  it('changes no provider at the token sign-in: a Pro account keeps the provider it had until the setup choice', () => {
    const run = runConnect({ exchange: { status: 200, body: exchangeBody }, poll: { status: 200, body: proReady } },
      { CLAUDE_MEM_PROVIDER: 'gemini' });
    expect(run.outcome).toBe('connected');
    expect(run.settings.CLAUDE_MEM_PROVIDER).toBe('gemini');
    expect(run.settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN).toBe('cm_pro_tok');
    // Fifth pass: only the sync part is saved at sign-in; the memory key waits for CMEM Pro / On The Go.
    expect(run.settings.CLAUDE_MEM_PRO_MEMORY_KEY ?? '').toBe('');
    expect(run.settings.CLAUDE_MEM_PRO_TRIAL_STATE ?? '').toBe('');
    expect(run.settings.CLAUDE_MEM_PRO_PLAN).toBe('pro');
  });

  it('a non-interactive run that keeps its persisted local provider never writes the memory key', () => {
    const run = runConnect({ exchange: { status: 200, body: exchangeBody }, poll: { status: 200, body: proReady } },
      { CLAUDE_MEM_PROVIDER: 'claude' }, false, undefined, `
        extra = { provider: await promptProvider({ provider: 'claude', providerSource: 'persisted' }, null, 'test-version') };`);
    expect(run.extra).toEqual({ provider: 'claude' });
    expect(run.settings.CLAUDE_MEM_PROVIDER).toBe('claude');
    expect(run.settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN).toBe('cm_pro_tok');
    expect(run.settings.CLAUDE_MEM_PRO_MEMORY_KEY ?? '').toBe('');
    expect(run.settings.CLAUDE_MEM_OPENROUTER_API_KEY ?? '').toBe('');
  });

  it('switches the hosted observer on only when the setup choice is CMEM Pro (On The Go)', () => {
    const run = runConnect({ exchange: { status: 200, body: exchangeBody }, poll: { status: 200, body: proReady } },
      { CLAUDE_MEM_PROVIDER: 'gemini' }, false, undefined, `
        const pairing = await install.startOnTheGoPairing('test-version');
        const delivered = await install.completeCmemTrialPairing(pairing, 'test-version');
        extra = { provider: install.activateBrowserEnrollment(delivered) };
      `);
    expect(run.extra).toEqual({ provider: 'openrouter' });
    expect(run.settings.CLAUDE_MEM_PROVIDER).toBe('openrouter');
    expect(run.settings.CLAUDE_MEM_OPENROUTER_BASE_URL).toBe('https://cmem.ai/api/inference/v1');
    // Written now, with the choice: the memory key (active on the gateway) and the trial fields.
    expect(run.settings.CLAUDE_MEM_OPENROUTER_API_KEY).toBe('cm_pro_tok');
    expect(run.settings.CLAUDE_MEM_PRO_TRIAL_STATE).toBe('active');
  });

  it('Cloud Sync with the current provider keeps that provider, and applies the Work View choice made after delivery', () => {
    const run = runConnect({ exchange: { status: 200, body: exchangeBody }, poll: { status: 200, body: proReady } },
      { CLAUDE_MEM_PROVIDER: 'gemini' }, false, undefined, `
        const pairing = await install.startOnTheGoPairing('test-version', 'cloud_sync_monthly', true);
        const delivered = await install.completeCmemTrialPairing(pairing, 'test-version');
        extra = { memory: delivered.memory, shareWorkView: pairing.shareWorkView };
      `);
    expect(run.extra).toEqual({ memory: null, shareWorkView: true });
    expect(run.settings.CLAUDE_MEM_PROVIDER).toBe('gemini');
    expect(run.settings.CLAUDE_MEM_PRO_MEMORY_KEY ?? '').toBe('', 'Cloud Sync never writes the memory key');
    expect(run.settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN).toBe('cm_pro_tok');
    expect(run.settings.CLAUDE_MEM_WORK_VIEW_SHARED_STATE).toBe('true');
  });

  it('nothing is delivered or saved without the confirm, and a refused confirm falls back to the browser', () => {
    const run = runConnect({ exchange: { status: 200, body: exchangeBody }, poll: { status: 200, body: proReady },
      confirm: { status: 409, body: { status: 'refused', reason: 'wrong_account', error: 'x' } } });
    expect(run.outcome).toBe('browser');
    expect(run.output).toContain(INSTALL_TOKEN_CONFIRM_MESSAGES.wrong_account);
    expect(run.seen.map(u => new URL(u).pathname)).toEqual(['/api/installer/token/exchange', '/api/installer/token/confirm']);
    expect(run.settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN ?? '').toBe('');
    expect(run.bodies[1]).toEqual({ install_state: 'update', pairing_id: pairingId, secret: exchangeBody.secret, confirmed_by: 'flag', account: 'a@example.com' });
  });

  it('an agent shell with no --account names the account, confirms nothing and refuses', () => {
    const run = runConnect({ exchange: { status: 200, body: exchangeBody }, poll: { status: 200, body: syncReady } }, undefined, false, undefined, '', { account: null });
    expect(run.outcome).toBe('refused');
    expect(run.output).toContain(NON_INTERACTIVE_ACCOUNT_HELP.missing('a@example.com (TeamBrain team: Acme Platform)', 'a@example.com'));
    expect(run.output).toContain('--account a@example.com');
    expect(run.seen.map(u => new URL(u).pathname)).toEqual(['/api/installer/token/exchange']);
    expect(run.settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN ?? '').toBe('');
  });

  it('an agent shell whose --account does not match refuses and confirms nothing', () => {
    const run = runConnect({ exchange: { status: 200, body: exchangeBody }, poll: { status: 200, body: syncReady } }, undefined, false, undefined, '', { account: 'b@example.com' });
    expect(run.outcome).toBe('refused');
    expect(run.output).toContain(NON_INTERACTIVE_ACCOUNT_HELP.mismatch('a@example.com (TeamBrain team: Acme Platform)', 'a@example.com'));
    expect(run.seen.map(u => new URL(u).pathname)).toEqual(['/api/installer/token/exchange']);
    expect(Object.keys(run.settings)).toEqual([]);
  });

  it('an agent shell whose --account matches (trimmed, any case) confirms as "flag" with that account', () => {
    const run = runConnect({ exchange: { status: 200, body: exchangeBody }, poll: { status: 200, body: syncReady } }, undefined, false, undefined, '', { account: ' A@Example.COM ' });
    expect(run.outcome).toBe('connected');
    expect(run.seen.map(u => new URL(u).pathname).slice(0, 2)).toEqual(['/api/installer/token/exchange', '/api/installer/token/confirm']);
    expect(run.bodies[1]).toEqual({ install_state: 'update', pairing_id: pairingId, secret: exchangeBody.secret, confirmed_by: 'flag', account: 'A@Example.COM' });
    expect(run.settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN).toBe('cm_pro_tok');
  });

  it('a terminal asks (confirmed as "interactive"); a matching --account skips the question; an agent shell needs a match', () => {
    const account = { email: 'a@example.com', team: null };
    expect(installTokenConfirmStep(undefined, account, true)).toBe('ask');
    expect(installTokenConfirmStep('b@example.com', account, true)).toBe('ask');
    expect(installTokenConfirmStep(' A@EXAMPLE.com', account, true)).toBe('flag');
    expect(installTokenConfirmStep(' A@EXAMPLE.com', account, false)).toBe('flag');
    expect(installTokenConfirmStep(undefined, account, false)).toBe('missing');
    expect(installTokenConfirmStep('  ', account, false)).toBe('missing');
    expect(installTokenConfirmStep('b@example.com', account, false)).toBe('mismatch');
    const install = readFileSync(join(import.meta.dir, '../../src/npx-cli/commands/install.ts'), 'utf8');
    const connect = install.slice(install.indexOf('export async function connectWithInstallToken'), install.indexOf('export function noteDeviceCode'));
    expect(connect).toMatch(/const decision = await confirmInstallerAccount\(exchanged\.account, true\);[\s\S]*?confirmedBy = 'interactive';/);
  });

  it('Ctrl-C while the token sign-in finishes cancels the install instead of opening the browser', () => {
    const run = runConnect({ exchange: { status: 200, body: exchangeBody }, poll: { status: 200, body: { status: 'pending', stage: 'awaiting_login' } } },
      undefined, false, undefined, '', { before: `setTimeout(() => process.emit('SIGINT'), 150);` });
    expect(run.outcome).toBe('cancelled');
    expect(run.seen.map(u => new URL(u).pathname)).not.toContain('/api/installer/oauth/start');
  });

  it('falls back to the browser sign-in when the token is refused, without printing it', () => {
    const run = runConnect({ exchange: { status: 410, body: { status: 'refused', reason: 'expired', error: 'This install command expired (they last 15 minutes). Copy a fresh one from https://cmem.ai/connect.' } } });
    expect(run.outcome).toBe('browser');
    expect(run.output).toContain('This install command expired');
    expect(run.output).toContain(INSTALL_TOKEN_NOT_USED);
    expect(run.output).not.toContain('Signing in through the browser instead');
    expect(run.seen.map(u => new URL(u).pathname)).toEqual(['/api/installer/token/exchange']);
    expect(run.output).not.toContain(TOKEN);
  });

  it('falls back when the server has the feature off', () => {
    const run = runConnect({ exchange: { status: 404, body: { error: 'Not found' } } });
    expect(run.outcome).toBe('browser');
    expect(run.output).toContain('does not accept install commands right now');
  });

  it('sends the sign-in start install facts on the confirm, not the exchange (never the website ref)', () => {
    const run = runConnect({
      exchange: { status: 200, body: exchangeBody },
      poll: { status: 200, body: { status: 'authenticated', user_id: 'user-a', email: 'a@example.com' } },
    });
    expect(run.bodies[0]).toMatchObject({ token: '<the token>' });
    // cmem.ai records install facts only at the confirm: an unconfirmed pairing is not a bound install.
    expect(run.bodies[0]).not.toHaveProperty('install_state');
    expect(run.bodies[1]).toMatchObject({ install_state: 'update', confirmed_by: 'flag' });
    for (const body of run.bodies.slice(0, 2)) {
      expect(body).not.toHaveProperty('web_ref');
      expect(body).not.toHaveProperty('source');
    }
  });

  it('takes the browser links from the confirm answer (the exchange has none, and no device code)', () => {
    const run = runConnect({ exchange: { status: 200, body: exchangeBody }, poll: freePollEarly }, undefined, false, undefined, `
      const pairing = await install.startOnTheGoPairing('test-version');
      extra = { checkout: pairing.checkoutUrl, code: pairing.userCode, preApproved: pairing.preApproved };`);
    expect(run.outcome).toBe('connected');
    expect(run.extra).toEqual({ checkout: confirmBody.checkout_url, code: '', preApproved: true });
    expect(exchangeBody).not.toHaveProperty('checkout_url');
  });

  // On The Go in the browser setup page after --token: no second browser sign-in when the token pairing can serve.
  const onTheGo = (offer: string | undefined) => `
    try {
      const pairing = await install.startOnTheGoPairing('test-version', ${JSON.stringify(offer)});
      extra = { pairingId: pairing.pairingId, offer: pairing.cloudSyncOffer ?? null };
    } catch (error) {
      extra = { error: String(error) };
    }`;

  it('On The Go reuses the token pairing of an account the token already connected, with no new sign-in', () => {
    const run = runConnect({ exchange: { status: 200, body: exchangeBody }, poll: { status: 200, body: syncReady } }, undefined, false, undefined, onTheGo('cloud_sync_monthly'));
    expect(run.extra).toEqual({ pairingId, offer: 'cloud_sync_monthly' });
    expect(run.seen.map(u => new URL(u).pathname)).toEqual(['/api/installer/token/exchange', '/api/installer/token/confirm', '/api/pro/trial/poll']);
  });

  it('On The Go for CMEM Pro reuses a free account token pairing (same checkout, no offer)', () => {
    const run = runConnect({
      exchange: { status: 200, body: exchangeBody },
      poll: { status: 200, body: { status: 'authenticated', user_id: 'user-a', email: 'a@example.com' } },
    }, undefined, false, undefined, onTheGo(undefined));
    expect(run.extra).toEqual({ pairingId, offer: null });
    expect(run.seen.map(u => new URL(u).pathname)).not.toContain('/api/installer/oauth/start');
  });

  const freePoll = { status: 200, body: { status: 'authenticated', user_id: 'user-a', email: 'a@example.com' } };

  it('a Cloud Sync offer is added to the free account token pairing: no second sign-in', () => {
    const run = runConnect({ exchange: { status: 200, body: exchangeBody }, poll: freePoll, offer: 'echo' }, undefined, false, undefined, onTheGo('cloud_sync_annual'));
    expect(run.extra).toEqual({ pairingId, offer: 'cloud_sync_annual' });
    const paths = run.seen.map(u => new URL(u).pathname);
    expect(paths).toEqual(['/api/installer/token/exchange', '/api/installer/token/confirm', '/api/pro/trial/poll', '/api/installer/token/offer']);
    expect(run.bodies[3]).toEqual({ pairing_id: pairingId, secret: exchangeBody.secret, cloud_sync_offer: 'cloud_sync_annual', cloud_sync_contract: 1 });
  });

  it('a server without the offer route (or a refusal) falls back to its own sign-in and says so', () => {
    const run = runConnect({ exchange: { status: 200, body: exchangeBody }, poll: freePoll, offer: { status: 404, body: { error: 'Not found' } } },
      undefined, false, undefined, onTheGo('cloud_sync_monthly'));
    expect(run.seen.map(u => new URL(u).pathname)).toContain('/api/installer/oauth/start');
    expect(run.output).toContain('Cloud Sync starts its own sign-in');
    // Fifth pass: before that second sign-in, which account to use.
    expect(run.output).toContain(installTokenLinkedHelp('a@example.com (TeamBrain team: Acme Platform)'));
  });

  it('every way the held token pairing is not used drops it, so it is never handed out later', () => {
    // An offer the pairing cannot take (CMEM Pro after a Cloud Sync offer was added, or the offer route refusing)
    // drops it: the next On The Go starts its own sign-in instead of reusing it.
    for (const [first, second, offer] of [
      ['cloud_sync_annual', undefined, 'echo'],
      ['cloud_sync_monthly', 'cloud_sync_monthly', { status: 404, body: { error: 'Not found' } }],
    ] as const) {
      const run = runConnect({ exchange: { status: 200, body: exchangeBody }, poll: freePoll, offer: offer as Route | 'echo' },
        undefined, false, undefined, `
          const firstTry = await install.startOnTheGoPairing('test-version', ${JSON.stringify(first)}).then(p => p.pairingId, e => String(e));
          const before = seen.length;
          const secondTry = await install.startOnTheGoPairing('test-version', ${JSON.stringify(second)}).then(p => p.pairingId, e => String(e));
          extra = { firstTry, after: seen.slice(before).map(u => new URL(u).pathname) };`);
      const extra = run.extra as { firstTry: string; after: string[] };
      expect(extra.after).not.toContain('/api/installer/token/offer');
      expect(extra.after).toContain('/api/installer/oauth/start');
    }
  });

  it('an offer answer whose checkout is not that offer is refused', () => {
    const run = runConnect({
      exchange: { status: 200, body: exchangeBody }, poll: freePoll,
      offer: { status: 200, body: { checkout_url: `https://cmem.ai/api/pro/trial/claim?pairing=${pairingId}&trial=30`, cloud_sync_offer: 'cloud_sync_monthly', cloud_sync_contract: 1 } },
    }, undefined, false, undefined, onTheGo('cloud_sync_monthly'));
    expect(run.seen.map(u => new URL(u).pathname)).toContain('/api/installer/oauth/start');
  });

  it('an expired (or nearly expired) token pairing is dropped and a fresh pairing started', () => {
    const run = runConnect({ exchange: { status: 200, body: { ...exchangeBody, expires_in: 30 } }, poll: freePoll },
      undefined, false, undefined, onTheGo(undefined));
    expect(run.seen.map(u => new URL(u).pathname)).toContain('/api/installer/oauth/start');
    expect(run.extra).toMatchObject({ error: expect.stringContaining('sign-in') });
  });

  it('a token pairing that already delivered is reused whatever its expiry (nothing left to poll)', () => {
    const run = runConnect({ exchange: { status: 200, body: { ...exchangeBody, expires_in: 30 } }, poll: { status: 200, body: syncReady } },
      undefined, false, undefined, onTheGo('cloud_sync_monthly'));
    expect(run.extra).toEqual({ pairingId, offer: 'cloud_sync_monthly' });
  });

  it('accepts an exchange answer that echoes the setup id it was sent (the token is spent by then)', () => {
    const before = `
      process.env.CLAUDE_MEM_TELEMETRY = 'on'; delete process.env.DO_NOT_TRACK;
      const setupState = await import('./src/shared/setup-state.ts');
      setupState.startSetupSession();
      const flow = setupState.readSetupTelemetryContext().setup_flow_id;`;
    const run = runConnect({ exchange: { status: 200, body: exchangeBody }, poll: freePoll, echoSetupFlow: true },
      undefined, false, undefined, `extra = { flow };`, { before });
    const flow = run.extra as { flow: string };
    expect(run.bodies[0]).toMatchObject({ setup_flow_id: flow.flow });
    expect(run.outcome).toBe('connected');
    expect(run.output).not.toContain('Signing in through the browser instead');
  });

  it('falls back when the answer is not a pairing this installer accepts', () => {
    const badExchange = runConnect({ exchange: { status: 200, body: { ...exchangeBody, secret: 'short' } } });
    expect(badExchange.outcome).toBe('browser');
    expect(badExchange.seen).toHaveLength(1);
    const badConfirm = runConnect({ exchange: { status: 200, body: exchangeBody },
      confirm: { status: 200, body: { ...confirmBody, authorization_url: 'https://evil.example/login' } } });
    expect(badConfirm.outcome).toBe('browser');
    expect(badConfirm.seen.map(u => new URL(u).pathname)).toEqual(['/api/installer/token/exchange', '/api/installer/token/confirm']);
  });
});

describe('fifth pass', () => {
  it('On The Go: an existing setup counts only from before this run; a token that delivered memory is switched on', () => {
    const { onTheGoWithExistingSetup } = require('../../src/npx-cli/commands/install.ts');
    const base = { hostedObserverBeforeRun: false, alreadyPro: false, tokenMemoryDelivered: false };
    // The page reports alreadyPro because the token sign-in just saved sync: the delivered memory is still switched on.
    expect(onTheGoWithExistingSetup({ ...base, alreadyPro: true, tokenMemoryDelivered: true })).toBe('activate-token');
    expect(onTheGoWithExistingSetup({ ...base, tokenMemoryDelivered: true })).toBe('activate-token');
    // A hosted observer that was active before this run is kept.
    expect(onTheGoWithExistingSetup({ ...base, hostedObserverBeforeRun: true, alreadyPro: true, tokenMemoryDelivered: true })).toBe('keep');
    // The page's default offer with an existing plan is no purchase: the token's memory is still switched on (final review).
    expect(onTheGoWithExistingSetup({ ...base, alreadyPro: true, tokenMemoryDelivered: true, cloudSyncOffer: 'cloud_sync_monthly' })).toBe('activate-token');
    expect(onTheGoWithExistingSetup({ ...base, alreadyPro: true })).toBe('keep');
    expect(onTheGoWithExistingSetup(base)).toBe('pair');
    const install = readFileSync(join(import.meta.dir, '../../src/npx-cli/commands/install.ts'), 'utf8');
    // Read before the token step, so the token's own sync connection is not "before this run".
    expect(install.indexOf('const setupBeforeRun')).toBeLessThan(install.indexOf('const outcome = await connectWithInstallToken('));
    expect(install).toMatch(/hostedObserverBeforeRun: setupBeforeRun\.hostedObserver,\n\s+alreadyPro: state\.alreadyPro,/);
    expect(install).not.toMatch(/if \(state\.alreadyPro\) \{/);
  });

  it('rejects --token with --setup defer, with a clear message', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'claude-mem-install-token-'));
    try {
      const result = Bun.spawnSync([process.execPath, 'src/npx-cli/index.ts', 'install', '--token', TOKEN, '--setup', 'defer'], {
        cwd: process.cwd(), env: { ...process.env, CLAUDE_MEM_DATA_DIR: dataDir, CLAUDE_MEM_TELEMETRY: '0' }, stdout: 'pipe', stderr: 'pipe',
      });
      const output = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
      expect(result.exitCode).toBe(1);
      expect(output).toContain('--token cannot be used with --setup defer');
      expect(output).not.toContain(TOKEN);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('turning sync off when this installer sees none says it may be in the worker environment', () => {
    const { cloudSyncTurnOffSource } = require('../../src/shared/setup-state.ts');
    expect(cloudSyncTurnOffSource('off', undefined)).toBe('off');
    expect(cloudSyncTurnOffSource('off', 'env')).toBe('env');
    expect(cloudSyncTurnOffSource('settings', 'env')).toBe('env', 'the page saw the worker: it wins when it differs');
    expect(cloudSyncTurnOffSource('settings', 'off')).toBe('settings');
    expect(cloudSyncTurnOffSource('env', 'settings')).toBe('settings');
    for (const [source, note] of [[undefined, 'worker-env'], ['env', 'turn-off'], ['off', 'worker-env']] as const) {
      const run = runConnect({ exchange: { status: 200, body: exchangeBody }, poll: freePollOuter }, undefined, false, undefined, `
        install.setBrowserCloudSyncAnswerForTests('turn-off', ${JSON.stringify(source ?? null)} ?? undefined);
        await promptProvider({ provider: 'claude', providerSource: 'browser' }, null, 'test-version');`);
      expect(run.output).toContain(CLOUD_SYNC_ENV_NOTES[note]);
      expect(run.output).not.toContain('Cloud Sync is off.');
    }
    // The page sends the source it saw with its answer.
    const page = readFileSync(join(import.meta.dir, '../../src/ui/my-work/src/setup/setup-page.tsx'), 'utf8');
    expect(page).toContain('...(cloudSync ? { cloudSync, ...(data.cloudSyncSource ? { cloudSyncSource: data.cloudSyncSource } : {}) } : {})');
  });

  it('the confirm step reuses the confirmed-by type for "flag"', () => {
    const source = readFileSync(join(import.meta.dir, '../../src/npx-cli/install/install-token.ts'), 'utf8');
    expect(source).toContain("Extract<InstallTokenConfirmedBy, 'flag'> | 'ask' | NonInteractiveAccountRefusal");
    expect(installTokenConfirmStep('a@example.com', { email: 'a@example.com', team: null }, false)).toBe('flag');
  });
});

describe('the browser sign-in names its account too', () => {
  it('records the email the login poll reports', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'claude-mem-install-token-'));
    try {
      const script = `
        globalThis.fetch = async () => new Response(JSON.stringify({ status: 'authenticated', user_id: 'u', email: 'b@example.com' }), { status: 200 });
        const { completeInstallerOAuthLogin } = await import('./src/npx-cli/commands/install.ts');
        const pairing = { pairingId: 'p', secret: 's', userCode: 'ABCD-2345', authorizationUrl: 'https://cmem.ai/login', checkoutUrl: 'https://cmem.ai/x', pollIntervalMs: 1 };
        const ok = await completeInstallerOAuthLogin(pairing, 'test-version');
        console.log('__ACCOUNT__=' + JSON.stringify({ ok, account: pairing.account }));
      `;
      const result = Bun.spawnSync([process.execPath, '--eval', script], {
        cwd: process.cwd(), env: { ...process.env, CLAUDE_MEM_DATA_DIR: dataDir, CLAUDE_MEM_TELEMETRY: '0' }, stdout: 'pipe', stderr: 'pipe',
      });
      const output = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
      expect(result.exitCode, output).toBe(0);
      expect(JSON.parse(output.match(/__ACCOUNT__=(.*)/)![1])).toEqual({ ok: true, account: { email: 'b@example.com', team: null } });
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('a pre-approved (token) pairing shows no device code at any stage', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'claude-mem-install-token-'));
    try {
      const script = `
        const answers = [{ status: 'pending', stage: 'awaiting_approval' }, { status: 'pending', stage: 'awaiting_checkout' }, { status: 'authenticated', user_id: 'u' }];
        globalThis.fetch = async () => { const a = answers.shift(); return new Response(JSON.stringify(a), { status: a.status === 'pending' ? 202 : 200 }); };
        const { completeInstallerOAuthLogin } = await import('./src/npx-cli/commands/install.ts');
        const pairing = { pairingId: 'p', secret: 's', userCode: 'ABCD-2345', authorizationUrl: 'https://cmem.ai/login', checkoutUrl: 'https://cmem.ai/x', pollIntervalMs: 1, preApproved: true };
        console.log('__OK__=' + await completeInstallerOAuthLogin(pairing, 'test-version'));
      `;
      const result = Bun.spawnSync([process.execPath, '--eval', script], {
        cwd: process.cwd(), env: { ...process.env, CLAUDE_MEM_DATA_DIR: dataDir, CLAUDE_MEM_TELEMETRY: '0' }, stdout: 'pipe', stderr: 'pipe',
      });
      const output = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
      expect(output).toContain('__OK__=true');
      expect(output).toContain('Finishing the connection to your account…');
      expect(output).toContain('Connecting your account…');
      expect(output).not.toContain('ABCD-2345');
      expect(output).not.toMatch(/Enter code|browser to finish/);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('saying no after a browser sign-in says the browser already linked the account, and how to undo it', () => {
    expect(SWITCH_ACCOUNT_HELP.browser).not.toContain('Nothing was connected');
    expect(SWITCH_ACCOUNT_HELP.browser).toContain('already linked it to that account on cmem.ai');
    expect(SWITCH_ACCOUNT_HELP.browser).toContain('support@cmem.ai');
    expect(SWITCH_ACCOUNT_HELP.token).toContain('Nothing was connected');
  });

  it('a --token run in an agent shell is not deferred by default, so the sign-in it made is used', () => {
    const install = readFileSync(join(import.meta.dir, '../../src/npx-cli/commands/install.ts'), 'utf8');
    const deferred = install.slice(install.indexOf('const defaultDeferredSetup'), install.indexOf('const deferSetup'));
    expect(deferred).toContain('!options.installToken');
  });

  it('one setup id for the exchange, the confirm, the offer and the setup session', async () => {
    const run = runConnect({ exchange: { status: 200, body: exchangeBody }, poll: { status: 200, body: { status: 'authenticated', user_id: 'user-a', email: 'a@example.com' } }, offer: 'echo', echoSetupFlow: true },
      undefined, false, undefined, `await install.startOnTheGoPairing('test-version', 'cloud_sync_monthly');`, { before: `
        process.env.CLAUDE_MEM_TELEMETRY = 'on'; delete process.env.DO_NOTTRACK; delete process.env.DO_NOT_TRACK;
        const early = await import('./src/npx-cli/commands/install.ts');
        const prepared = early.prepareInstallTokenSetupFlowId();
        globalThis.__prepared = prepared;` });
    const exchanged = run.bodies[0]?.setup_flow_id;
    expect(typeof exchanged).toBe('string');
    expect(run.bodies[1]).toMatchObject({ setup_flow_id: exchanged });
    const offer = run.bodies.find(b => b && 'cloud_sync_offer' in b && 'secret' in b);
    expect(offer).toMatchObject({ setup_flow_id: exchanged });
    const install = readFileSync(join(import.meta.dir, '../../src/npx-cli/commands/install.ts'), 'utf8');
    expect(install).toMatch(/startSetupSession\(undefined, [^\n]*, preparedSetupFlowId\);/);
    const { startSetupSession, readSetupTelemetryContext, endSetupSession } = await import('../../src/shared/setup-state.js');
    const dir = mkdtempSync(join(tmpdir(), 'claude-mem-setup-id-'));
    try {
      const statePath = join(dir, 'setup-state.json');
      startSetupSession(statePath, false, exchanged as string);
      expect(readSetupTelemetryContext(statePath)?.setup_flow_id).toBe(exchanged);
      endSetupSession(statePath);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('asks before connecting after a browser sign-in, and skips the device code for a token pairing', () => {
    const install = readFileSync(join(import.meta.dir, '../../src/npx-cli/commands/install.ts'), 'utf8');
    const login = install.slice(install.indexOf('async function requireInstallerOAuthLogin'), install.indexOf('/** Overridable in tests'));
    expect(login).toContain('declined = await confirmInstallerAccount(account, false) !== \'connect\';');
    expect(install).toMatch(/if \(!pairing\.preApproved\) noteDeviceCode\(pairing\);/);
  });

  /** completeInstallerOAuthLogin on one poll answer, with a confirm hook that answers `yes`. */
  function runLogin(poll: Record<string, unknown>, yes: boolean) {
    const dataDir = mkdtempSync(join(tmpdir(), 'claude-mem-install-token-'));
    try {
      const script = `
        globalThis.fetch = async () => new Response(${JSON.stringify(JSON.stringify(poll))}, { status: 200 });
        const { completeInstallerOAuthLogin } = await import('./src/npx-cli/commands/install.ts');
        const pairing = { pairingId: 'p', secret: 's', userCode: 'ABCD-2345', authorizationUrl: 'https://cmem.ai/login', checkoutUrl: 'https://cmem.ai/x', pollIntervalMs: 1 };
        const asked = [];
        const ok = await completeInstallerOAuthLogin(pairing, 'test-version', async (account) => { asked.push(account); return ${yes}; });
        console.log('__LOGIN__=' + JSON.stringify({ ok, asked, delivered: !!pairing.delivered }));
      `;
      const result = Bun.spawnSync([process.execPath, '--eval', script], {
        cwd: process.cwd(), env: { ...process.env, CLAUDE_MEM_DATA_DIR: dataDir, CLAUDE_MEM_TELEMETRY: '0' }, stdout: 'pipe', stderr: 'pipe',
      });
      const output = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
      expect(result.exitCode, output).toBe(0);
      const settingsPath = join(dataDir, 'settings.json');
      return {
        ...(JSON.parse(output.match(/__LOGIN__=(.*)/)![1]) as { ok: boolean; asked: unknown[]; delivered: boolean }),
        settings: existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, string> : {},
      };
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  }
  const readyWithEmail = { status: 'ready', user_id: 'user-b', email: 'b@example.com', setup_token: 'cm_pro_tok', hub_url: 'https://sync.cmem.ai', plan: 'cloud_sync' };

  it('names the account on a ready answer and saves nothing until the person says yes', () => {
    const declined = runLogin(readyWithEmail, false);
    expect(declined).toMatchObject({ ok: false, asked: [{ email: 'b@example.com', team: null }], delivered: false });
    expect(declined.settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN ?? '').toBe('');
    const accepted = runLogin(readyWithEmail, true);
    expect(accepted).toMatchObject({ ok: true, delivered: true });
    expect(accepted.settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN).toBe('cm_pro_tok');
  });

  it('asks nothing when the poll email is not one parseInstallerAccount accepts', () => {
    for (const poll of [{ ...readyWithEmail, email: 'not-an-email' }, { status: 'authenticated', user_id: 'u', email: 'nobody' }]) {
      const run = runLogin(poll, false);
      expect(run.asked).toEqual([]);
      expect(run.ok).toBe(true);
    }
  });

  it('a no after a browser sign-in cancels the install with status 0 and browser-path words', () => {
    expect(SWITCH_ACCOUNT_HELP.browser).not.toContain('install command');
    expect(SWITCH_ACCOUNT_HELP.browser).toContain('run this command again');
    expect(SWITCH_ACCOUNT_HELP.token).toContain('copy a new install command');
    const install = readFileSync(join(import.meta.dir, '../../src/npx-cli/commands/install.ts'), 'utf8');
    const login = install.slice(install.indexOf('async function requireInstallerOAuthLogin'), install.indexOf('/** Overridable in tests'));
    expect(login).toMatch(/if \(declined\) \{\n\s+log\.info\(SWITCH_ACCOUNT_HELP\.browser\);\n\s+return 'cancelled';/);
    expect(login).toMatch(/function exitCancelledSignIn\(\): never \{[\s\S]*?process\.exit\(0\);/);
    // Every caller turns 'cancelled' into that exit before treating null as a failure (status 1).
    const calls = install.split('await requireInstallerOAuthLogin(version);').slice(1);
    expect(calls).toHaveLength(3);
    for (const after of calls) expect(after.slice(0, 120)).toMatch(/^\n\s+if \((pairing|signedIn) === 'cancelled'\) exitCancelledSignIn\(\);/);
  });

  it('the token sign-in changes no provider, and sits before the alias strip and its comment', () => {
    const install = readFileSync(join(import.meta.dir, '../../src/npx-cli/commands/install.ts'), 'utf8');
    expect(install).toContain('const outcome = await connectWithInstallToken(options.installToken, version, options.installAccount);');
    expect(install).toContain("if (outcome === 'refused') process.exit(1);");
    expect(install).not.toContain('keepProvider');
    const connect = install.slice(install.indexOf('export async function connectWithInstallToken'), install.indexOf('export function noteDeviceCode'));
    expect(connect).not.toContain('activateBrowserEnrollment(');
    const token = install.indexOf('if (options.installToken) {');
    expect(token).toBeLessThan(install.indexOf('// A pre-12.4.7 `alias claude-mem=`'));
    expect(install.indexOf('// A pre-12.4.7 `alias claude-mem=`')).toBeLessThan(install.indexOf('  stripLegacyClaudeMemAliasUnlessSkipped({ warn: log.warn });'));
    expect(install).toMatch(/TODO: send install_id from installIdForSignIn\(\)/);
  });

  it('offers the account choices from their one definition', () => {
    expect(ACCOUNT_DECISIONS.map(value => ACCOUNT_DECISION_LABELS[value])).toEqual([
      'Yes, connect this account', 'No, sign in with a different account in the browser', 'No, stop the install',
    ]);
    const install = readFileSync(join(import.meta.dir, '../../src/npx-cli/commands/install.ts'), 'utf8');
    expect(install).toContain("ACCOUNT_DECISIONS.filter(value => canSwitch || value !== 'switch')");
    expect(install).not.toContain("['connect', 'switch', 'cancel'] as const");
  });
});

describe('the Claude plan without --token', () => {
  it('keeps an existing sync connection on every install path (no token involved)', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'claude-mem-install-token-'));
    try {
      writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
        CLAUDE_MEM_PROVIDER: 'openrouter',
        CLAUDE_MEM_OPENROUTER_API_KEY: 'cm_pro_existing',
        CLAUDE_MEM_OPENROUTER_BASE_URL: 'https://cmem.ai/api/inference/v1',
        CLAUDE_MEM_OPENROUTER_MODEL: 'cmem-observer',
        CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'sync-existing',
        CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user-x',
        CLAUDE_MEM_CLOUD_SYNC_HUB_URL: 'https://sync.cmem.ai',
        CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: 'device-1',
      }, null, 2));
      const script = `
        globalThis.fetch = async () => { throw new Error('no network expected'); };
        const { promptProvider } = await import('./src/npx-cli/commands/install.ts');
        console.log('__PROVIDER__=' + await promptProvider({ provider: 'claude', providerSource: 'flag' }, null, 'test-version'));
      `;
      const result = Bun.spawnSync([process.execPath, '--eval', script], {
        cwd: process.cwd(), env: { ...process.env, CLAUDE_MEM_DATA_DIR: dataDir, CLAUDE_MEM_TELEMETRY: '0' }, stdout: 'pipe', stderr: 'pipe',
      });
      const output = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
      expect(result.exitCode, output).toBe(0);
      expect(output).toContain('__PROVIDER__=claude');
      const settings = JSON.parse(readFileSync(join(dataDir, 'settings.json'), 'utf8')) as Record<string, string>;
      expect(settings.CLAUDE_MEM_PROVIDER).toBe('claude');
      expect(settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN).toBe('sync-existing');
      expect(settings.CLAUDE_MEM_CLOUD_SYNC_USER_ID).toBe('user-x');
      expect(settings.CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID).toBe('device-1');
      expect(settings.CLAUDE_MEM_OPENROUTER_API_KEY).toBe('');
      expect(settings.CLAUDE_MEM_OPENROUTER_BASE_URL).toBe('');
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

/**
 * "Keep Cloud Sync on?" in the terminal. The child has no TTY; `answer` stands in for an interactive terminal's
 * answer (setCloudSyncKeepPromptForTests), and without it the run is non-interactive.
 */
function runClaudePlan(initial: Record<string, string>, answer?: CloudSyncKeepDecision, env: Record<string, string> = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'claude-mem-keep-sync-'));
  try {
    writeFileSync(join(dataDir, 'settings.json'), JSON.stringify(initial, null, 2));
    const script = `
      globalThis.fetch = async () => { throw new Error('no network expected'); };
      const install = await import('./src/npx-cli/commands/install.ts');
      let asked = 0;
      if (${JSON.stringify(answer ?? null)}) install.setCloudSyncKeepPromptForTests(async () => { asked++; return ${JSON.stringify(answer ?? null)}; });
      const provider = await install.promptProvider({ provider: 'claude', providerSource: 'flag' }, null, 'test-version');
      console.log('__RESULT__=' + JSON.stringify({ provider, asked }));
    `;
    const result = Bun.spawnSync([process.execPath, '--eval', script], {
      cwd: process.cwd(), env: { ...process.env, CLAUDE_MEM_DATA_DIR: dataDir, CLAUDE_MEM_TELEMETRY: '0', ...env }, stdout: 'pipe', stderr: 'pipe',
    });
    const output = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
    expect(result.exitCode, output).toBe(0);
    const marker = output.match(/__RESULT__=(.*)/);
    expect(marker, output).not.toBeNull();
    return {
      output,
      ...(JSON.parse(marker![1]) as { provider: string; asked: number }),
      settingsPath: join(dataDir, 'settings.json'),
      settings: JSON.parse(readFileSync(join(dataDir, 'settings.json'), 'utf8')) as Record<string, string>,
    };
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
}

describe('"Keep Cloud Sync on?" when the Claude plan is picked in the terminal', () => {
  const syncOn = {
    CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'sync-existing',
    CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user-x',
    CLAUDE_MEM_CLOUD_SYNC_HUB_URL: 'https://sync.cmem.ai',
    CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: 'device-1',
    CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME: 'laptop',
    CLAUDE_MEM_PRO_PLAN: 'cloud_sync',
  };

  it('uses the owner wording, with Keep syncing first and the default', () => {
    expect(CLOUD_SYNC_KEEP_QUESTION.title).toBe('Keep Cloud Sync on?');
    expect(CLOUD_SYNC_KEEP_QUESTION.detail).toBe('Your memory runs on this computer either way. Cloud Sync copies it to your other machines.');
    expect(CLOUD_SYNC_KEEP_DECISIONS.map(value => CLOUD_SYNC_KEEP_LABELS[value])).toEqual(['Keep syncing', 'Turn off Cloud Sync']);
    const install = readFileSync(join(process.cwd(), 'src/npx-cli/commands/install.ts'), 'utf8');
    expect(install).toMatch(/message: `\$\{CLOUD_SYNC_KEEP_QUESTION\.title\} \$\{CLOUD_SYNC_KEEP_QUESTION\.detail\}`/);
    expect(install).toContain("initialValue: 'keep'");
  });

  it('sync on + keep: still syncing', () => {
    const run = runClaudePlan(syncOn, 'keep');
    expect(run.asked).toBe(1);
    expect(run.provider).toBe('claude');
    expect(run.settings.CLAUDE_MEM_PROVIDER).toBe('claude');
    for (const [key, value] of Object.entries(syncOn)) expect(run.settings[key]).toBe(value);
    expect(run.output).toContain('Cloud Sync stays on.');
  });

  it('sync on + turn off: blanks the sync connection (CLOUD_SYNC_OFF_SETTINGS) and nothing else', () => {
    const run = runClaudePlan(syncOn, 'turn-off');
    expect(run.asked).toBe(1);
    expect(run.settings.CLAUDE_MEM_PROVIDER).toBe('claude');
    for (const key of Object.keys(CLOUD_SYNC_OFF_SETTINGS)) expect(run.settings[key]).toBe('');
    expect(run.settings.CLAUDE_MEM_PRO_PLAN).toBe('cloud_sync');
    expect(run.output).toContain('Cloud Sync is off.');
  });

  it('sync off: no question', () => {
    const run = runClaudePlan({ CLAUDE_MEM_CLOUD_SYNC_TOKEN: '', CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user-x' }, 'turn-off');
    expect(run.asked).toBe(0);
    expect(run.settings.CLAUDE_MEM_CLOUD_SYNC_USER_ID).toBe('user-x');
    expect(run.output).not.toContain('Cloud Sync');
  });

  const syncEnv = {
    CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'sync-from-env', CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user-env', CLAUDE_MEM_CLOUD_SYNC_HUB_URL: 'https://sync.cmem.ai',
  };

  it('works out sync the way the worker does: the file with the environment on top', () => {
    expect(cloudSyncSource({}, {})).toBe('off');
    expect(cloudSyncSource(syncOn, {})).toBe('settings');
    expect(cloudSyncSource({}, syncEnv)).toBe('env');
    expect(cloudSyncSource(syncOn, { CLAUDE_MEM_CLOUD_SYNC_TOKEN: '' })).toBe('off');
    // 'env' only when the environment alone keeps the connection: a token from env with the rest in the file is
    // still ended by blanking the file.
    expect(cloudSyncSource({ ...syncOn, CLAUDE_MEM_CLOUD_SYNC_TOKEN: '' }, { CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'env-token' })).toBe('settings');
    expect(cloudSyncSource(syncOn, { CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'env-token' })).toBe('settings');
    const worker = readFileSync(join(process.cwd(), 'src/services/worker/http/routes/WorkViewRoutes.ts'), 'utf8');
    expect(worker).toContain("cloudSyncOn: cloudSyncSource(settings) !== 'off'");
  });

  it('sync from env vars: asks, and a turn-off says to change those vars instead of claiming it is off', () => {
    const run = runClaudePlan({}, 'turn-off', syncEnv);
    expect(run.asked).toBe(1);
    expect(run.output).toContain(cloudSyncEnvNote(true));
    expect(run.output).not.toContain('Cloud Sync is off.');
  });

  it('a token from env with the account and hub in settings.json: a turn-off blanks the file and ends sync', () => {
    const run = runClaudePlan(syncOn, 'turn-off', { CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'env-token' });
    expect(run.asked).toBe(1);
    for (const key of Object.keys(CLOUD_SYNC_OFF_SETTINGS)) expect(run.settings[key]).toBe('');
    expect(run.output).not.toContain(cloudSyncEnvNote(true));
    expect(cloudSyncSource(run.settings, { CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'env-token' })).toBe('off');
  });

  it('sync from env vars, non-interactive: the note names the env vars, not settings.json', () => {
    const run = runClaudePlan({}, undefined, syncEnv);
    expect(run.output).toContain(cloudSyncEnvNote(false));
    expect(run.output).not.toContain('settings.json');
  });

  it('non-interactive: keeps sync and prints how to turn it off', () => {
    const run = runClaudePlan(syncOn);
    expect(run.asked).toBe(0);
    for (const [key, value] of Object.entries(syncOn)) expect(run.settings[key]).toBe(value);
    // Names the settings file this run really uses: CLAUDE_MEM_DATA_DIR moved it away from ~/.claude-mem.
    expect(run.output).toContain(`Cloud Sync stays on; turn it off any time by setting CLAUDE_MEM_CLOUD_SYNC_TOKEN to "" in ${run.settingsPath}, then running npx claude-mem restart.`);
    expect(run.output).toContain(cloudSyncKeptNote(run.settingsPath));
    expect(run.output).not.toContain('~/.claude-mem/settings.json');
  });
});

describe('sixth review pass', () => {
  const proReady = { status: 'ready', user_id: 'user-a', setup_token: 'cm_pro_tok', hub_url: 'https://sync.cmem.ai',
    memory_key: 'cm_pro_tok', memory_base_url: 'https://cmem.ai/api/inference/v1', memory_model: 'cmem-observer', plan: 'pro' };
  const syncReady = { status: 'ready', user_id: 'user-a', setup_token: 'cm_pro_tok', hub_url: 'https://sync.cmem.ai', plan: 'cloud_sync' };
  const freePoll = { status: 'authenticated', user_id: 'user-a', email: 'a@example.com' };
  // The non-interactive default (no --provider), then the provider step as terminalAccountAndProvider runs it.
  const defaultProviderStep = `
    const opts = { provider: 'claude', providerSource: 'default' };
    install.applyInstallTokenToDefaultProvider(opts);
    const pairing = opts.provider === 'cmem' ? await install.startOnTheGoPairing('test-version') : null;
    extra = { optionProvider: opts.provider, provider: await promptProvider(opts, pairing, 'test-version') };`;

  it('a non-TTY --token with no --provider applies the CMEM Pro memory it delivered', () => {
    const run = runConnect({ exchange: { status: 200, body: exchangeBody }, poll: { status: 200, body: proReady } },
      undefined, false, undefined, defaultProviderStep);
    expect(run.extra).toEqual({ optionProvider: 'cmem', provider: 'openrouter' });
    expect(run.settings.CLAUDE_MEM_PROVIDER).toBe('openrouter');
    expect(run.settings.CLAUDE_MEM_OPENROUTER_BASE_URL).toBe('https://cmem.ai/api/inference/v1');
    expect(run.settings.CLAUDE_MEM_OPENROUTER_API_KEY).toBe('cm_pro_tok');
    expect(run.output).toContain('has CMEM Pro memory: using it (no --provider was given).');
    expect(run.output).not.toContain(TOKEN);
  });

  it('a free account keeps the Anthropic plan default and says which account and how to pick a provider', () => {
    for (const poll of [freePoll, syncReady]) {
      const run = runConnect({ exchange: { status: 200, body: exchangeBody }, poll: { status: 200, body: poll } },
        undefined, false, undefined, defaultProviderStep);
      expect(run.extra).toEqual({ optionProvider: 'claude', provider: 'claude' });
      expect(run.settings.CLAUDE_MEM_PROVIDER).toBe('claude');
      expect(run.settings.CLAUDE_MEM_OPENROUTER_API_KEY ?? '').toBe('');
      const lines = run.output.split('\n').filter(l => l.includes('Memory runs on your own Anthropic plan'));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('Connected a@example.com (TeamBrain team: Acme Platform).');
      expect(lines[0]).toContain('--provider <name>');
    }
  });

  it('an explicit --provider is never changed by the token', () => {
    const run = runConnect({ exchange: { status: 200, body: exchangeBody }, poll: { status: 200, body: proReady } },
      undefined, false, undefined, `
        const opts = { provider: 'claude', providerSource: 'flag' };
        install.applyInstallTokenToDefaultProvider(opts);
        extra = { optionProvider: opts.provider };`);
    expect(run.extra).toEqual({ optionProvider: 'claude' });
    const install = readFileSync(join(import.meta.dir, '../../src/npx-cli/commands/install.ts'), 'utf8');
    const step = install.slice(install.indexOf('const terminalAccountAndProvider = async'), install.indexOf('const signInForCmem'));
    expect(step.indexOf('applyInstallTokenToDefaultProvider(options)')).toBeGreaterThan(-1);
    expect(step.indexOf('applyInstallTokenToDefaultProvider(options)')).toBeLessThan(step.indexOf('providerNeedsAccount(options.provider)'));
  });

  it('a failed On The Go activation says what failed and keeps the existing setup, never a new pairing', () => {
    const install = readFileSync(join(import.meta.dir, '../../src/npx-cli/commands/install.ts'), 'utf8');
    const branch = install.slice(install.indexOf("if (onTheGo === 'activate-token')"), install.indexOf("} else if (onTheGo === 'keep')"));
    expect(branch).toContain('ON_THE_GO_TOKEN_FAILURES[');
    expect(branch).not.toContain('startPairing');
    // Every way out of the branch returns the kept setup.
    expect(branch.match(/return '([a-z-]+)'/g)).toEqual(["return 'go-kept-existing-pro'", "return 'go-kept-existing-pro'"]);
    expect(branch.trimEnd().endsWith("return 'go-kept-existing-pro';")).toBe(true);
  });

  it('a timeout while the answer body streams is a timeout, for the offer and the confirm', async () => {
    const { addInstallTokenOffer, confirmInstallToken } = await import('../../src/npx-cli/install/install-token.js');
    const original = globalThis.fetch;
    try {
      // The headers arrive; the body then aborts, as a timed-out stream does.
      globalThis.fetch = (async () => ({ ok: true, status: 200,
        json: async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); } }) as unknown as Response) as typeof fetch;
      expect(await addInstallTokenOffer({ pairingId: 'p', secret: 's', offer: 'cloud_sync_monthly', contract: 1 }))
        .toEqual({ ok: false, message: 'cmem.ai did not answer in time.' });
      expect(await confirmInstallToken({ pairingId: 'p', secret: 's', confirmedBy: 'flag' }))
        .toEqual({ ok: false, message: INSTALL_TOKEN_CONFIRM_MESSAGES.timeout });
      // A body that is not JSON is still just unreadable.
      globalThis.fetch = (async () => new Response('not json', { status: 200 })) as typeof fetch;
      expect(await confirmInstallToken({ pairingId: 'p', secret: 's', confirmedBy: 'flag' }))
        .toEqual({ ok: false, message: INSTALL_TOKEN_CONFIRM_MESSAGES.unavailable });
    } finally {
      globalThis.fetch = original;
    }
  });

  it('a token pairing finishes in install-command words, with no installer_oauth_completed', () => {
    const run = runConnect({ exchange: { status: 200, body: exchangeBody }, poll: { status: 200, body: syncReady } },
      undefined, false, undefined, '', { before: `
        process.env.CLAUDE_MEM_TELEMETRY = 'on'; delete process.env.DO_NOTTRACK; delete process.env.DO_NOT_TRACK;` });
    expect(run.outcome).toBe('connected');
    expect(run.output).toContain('Account connected.');
    expect(run.output).not.toMatch(/OAuth login complete|Browser authorization/);
    const events = run.bodies.map(b => b?.event).filter(Boolean);
    expect(events).not.toContain('installer_oauth_completed');
  });

  it('the wait names cmem.ai, not a browser, when a token pairing times out', async () => {
    const { SIGN_IN_FINISH_MESSAGES, signInPathOf } = await import('../../src/npx-cli/install/install-token.js');
    expect(SIGN_IN_FINISH_MESSAGES[signInPathOf({ preApproved: true })]).toEqual({ connected: 'Account connected.', timedOut: 'Timed out waiting for cmem.ai' });
    expect(SIGN_IN_FINISH_MESSAGES[signInPathOf({})].timedOut).toBe('Browser authorization timed out');
    const install = readFileSync(join(import.meta.dir, '../../src/npx-cli/commands/install.ts'), 'utf8');
    expect(install).toContain('log.error(`${SIGN_IN_FINISH_MESSAGES[signInPathOf(pairing)].timedOut}. ${rerun}.`);');
    expect(install).toContain("if (!pairing.preApproved) await captureCliEvent('installer_oauth_completed', { version });");
  });
});

describe('final review', () => {
  it('On The Go switches token memory on with the offer the setup page actually sends', async () => {
    const { onTheGoWithExistingSetup, ON_THE_GO_EXISTING_SETUP } = await import('../../src/npx-cli/commands/install.ts');
    const { setupCloudSyncOffer } = await import('../../src/shared/setup-funnel.js');
    // What the page sends for an On The Go choice: memoryBilling 'existing', so the default offer, always.
    const sent = setupCloudSyncOffer({ branch: 'go', memoryBilling: 'existing' });
    expect(sent).toBe('cloud_sync_monthly');
    const tokenRun = { hostedObserverBeforeRun: false, tokenMemoryDelivered: true, cloudSyncOffer: sent };
    // The token's sign-in saved sync, so the page reports alreadyPro and shows "Keep your existing plan": no purchase.
    expect(onTheGoWithExistingSetup({ ...tokenRun, alreadyPro: true })).toBe('activate-token');
    // A page that reports no plan shows the paid Cloud Sync card and opens checkout: that purchase keeps 'pair'.
    expect(onTheGoWithExistingSetup({ ...tokenRun, alreadyPro: false })).toBe('pair');
    expect(onTheGoWithExistingSetup({ ...tokenRun, alreadyPro: false, cloudSyncOffer: 'cloud_sync_annual' })).toBe('pair');
    // A hosted observer active before this run is kept, whatever the offer.
    expect(onTheGoWithExistingSetup({ ...tokenRun, alreadyPro: true, hostedObserverBeforeRun: true })).toBe('keep');
    expect([...ON_THE_GO_EXISTING_SETUP]).toEqual(['keep', 'activate-token', 'pair']);
    // The page opens checkout only when it reports no existing plan.
    const flow = readFileSync(join(import.meta.dir, '../../src/ui/my-work/src/setup/setup-flow.ts'), 'utf8');
    expect(flow).toContain("return state.branch === 'go' && !state.alreadyPro");
  });
  it('the token pairing expires counting from the exchange answer, not from after the confirm', () => {
    const run = runConnect({ exchange: { status: 200, body: exchangeBody }, poll: { status: 200, body: { status: 'authenticated', user_id: 'user-a', email: 'a@example.com' } } },
      undefined, false, undefined, `
        const pairing = await install.startOnTheGoPairing('test-version');
        extra = { expiresAt: pairing.expiresAt, exchangedAt: globalThis.__exchangedAt };`, { before: `
        const answer = globalThis.fetch;
        globalThis.fetch = async (url, init) => {
          const response = await answer(url, init);
          if (String(url).endsWith('/api/installer/token/exchange')) globalThis.__exchangedAt = Date.now();
          // The confirm (and the question before it) takes time: 1.5 s here.
          if (String(url).endsWith('/api/installer/token/confirm')) await new Promise(r => setTimeout(r, 1500));
          return response;
        };` });
    const { expiresAt, exchangedAt } = run.extra as { expiresAt: number; exchangedAt: number };
    const fromExchange = expiresAt - exchangedAt - exchangeBody.expires_in * 1000;
    expect(fromExchange).toBeGreaterThanOrEqual(-50);
    expect(fromExchange).toBeLessThan(500);
  });

  it('a token step that fails at the poll leaves no "already linked" account behind', () => {
    const run = runConnect({ exchange: { status: 200, body: exchangeBody }, poll: { status: 200, body: { status: 'expired' } } },
      undefined, false, undefined, `
        const opts = { provider: 'claude', providerSource: 'default' };
        install.applyInstallTokenToDefaultProvider(opts);`);
    expect(run.outcome).not.toBe('connected');
    expect(run.output).not.toContain('Memory runs on your own Anthropic plan');
    const install = readFileSync(join(import.meta.dir, '../../src/npx-cli/commands/install.ts'), 'utf8');
    const body = install.slice(install.indexOf('export async function connectWithInstallToken('), install.indexOf('export function noteDeviceCode'));
    expect(body.indexOf('installTokenAccount = exchanged.account;')).toBeGreaterThan(body.indexOf('await completeInstallerOAuthLogin(pairing'));
  });

  it('every failed install-command step uses the one shared wording, true whether or not a sign-in follows', () => {
    expect(INSTALL_TOKEN_NOT_USED).toBe("The install command could not be used; you'll be asked to sign in only if your memory provider needs an account.");
    const install = readFileSync(join(import.meta.dir, '../../src/npx-cli/commands/install.ts'), 'utf8');
    expect(install).not.toContain('Signing in through the browser instead');
    const body = install.slice(install.indexOf('export async function connectWithInstallToken('), install.indexOf('export function noteDeviceCode'));
    expect(body.match(/\$\{INSTALL_TOKEN_NOT_USED\}/g)?.length).toBe(6);
    const refused = runConnect({ exchange: { status: 500, body: {} } });
    expect(refused.outcome).toBe('browser');
    expect(refused.output).toContain(`cmem.ai answered HTTP 500. ${INSTALL_TOKEN_NOT_USED}`);
  });

  it('the state lists are const arrays whose types the code derives', async () => {
    const install = await import('../../src/npx-cli/commands/install.ts');
    expect([...install.INSTALL_TOKEN_OUTCOMES]).toEqual(['connected', 'browser', 'cancelled', 'refused']);
    expect(Object.keys(install.ON_THE_GO_TOKEN_FAILURES).sort()).toEqual([...install.ON_THE_GO_TOKEN_FAILURE_KINDS].sort());
    expect(Object.keys(install.TOKEN_DEFAULT_PROVIDER_NOTES).sort()).toEqual([...install.TOKEN_DEFAULT_PROVIDER_CASES].sort());
    const source = readFileSync(join(import.meta.dir, '../../src/npx-cli/commands/install.ts'), 'utf8');
    expect(source).not.toMatch(/Record<'[a-z-]+' \|/);
    expect(source).not.toMatch(/\): 'keep' \| 'activate-token' \| 'pair'/);
    expect(source).not.toMatch(/export type InstallTokenOutcome = '/);
  });
});
