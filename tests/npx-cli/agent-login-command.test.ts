import { expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const pairingId = 'a'.repeat(32);
const secret = 'b'.repeat(48);
const accessToken = 'access-token-value';
const setupToken = 'setup-token-value';
const userCode = 'ABCD-2345';
const loginClaim = `/api/pro/trial/claim?${new URLSearchParams({
  pairing: pairingId,
  product: 'cloud_sync',
  offer: 'cloud_sync_monthly',
  login_only: '1',
})}`;
const startBody = {
  pairing_id: pairingId,
  secret,
  user_code: userCode,
  authorization_url: `https://cmem.ai/login?next=${encodeURIComponent(loginClaim)}`,
  checkout_url: `https://cmem.ai/api/pro/trial/claim?${new URLSearchParams({
    pairing: pairingId,
    product: 'cloud_sync',
    offer: 'cloud_sync_monthly',
  })}`,
  cloud_sync_offer: 'cloud_sync_monthly',
  cloud_sync_contract: 1,
  poll_interval: 1,
  expires_in: 1800,
};
const readyBody = {
  status: 'ready',
  user_id: 'user_123',
  setup_token: setupToken,
  hub_url: 'https://sync.cmem.ai',
  plan: 'cloud_sync',
  cloud_sync: { offer_id: 'cloud_sync_monthly', status: 'trialing', trial_ends_at: '2026-12-01T00:00:00.000Z' },
};

function run(dataDir: string, steps: string): { exitCode: number; output: string; trialPosts: number } {
  const script = `
    let trialPosts = 0;
    globalThis.fetch = async (url, init) => {
      const target = String(url);
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      if (target.endsWith('/api/installer/oauth/start')) {
        return Response.json(${JSON.stringify(startBody)});
      }
      if (target.endsWith('/api/agent/signup/email')) {
        if (body?.email !== 'ada@example.com' || body?.pairing_id !== ${JSON.stringify(pairingId)}) {
          return Response.json({ error: 'invalid_email' }, { status: 400 });
        }
        return Response.json({ status: 'code_sent' });
      }
      if (target.endsWith('/api/agent/signup/email/verify')) {
        if (body?.code !== '123456') return Response.json({ error: 'code_invalid' }, { status: 401 });
        return Response.json({ status: 'authenticated', user_id: 'user_123', token_type: 'Bearer', access_token: ${JSON.stringify(accessToken)}, expires_in: 3600 });
      }
      if (target.endsWith('/api/agent/cloud-sync/trial')) {
        trialPosts += 1;
        const keys = Object.keys(body ?? {}).sort();
        if (keys.join(',') !== 'pairing_id,secret,user_code') return Response.json({ error: 'bad_body' }, { status: 400 });
        const header = new Headers(init?.headers).get('authorization');
        if (header !== 'Bearer ' + ${JSON.stringify(accessToken)}) return Response.json({ error: 'unauthorized' }, { status: 401 });
        return Response.json({ status: 'trial_started' });
      }
      if (target.endsWith('/api/pro/trial/poll')) {
        return Response.json(${JSON.stringify(readyBody)});
      }
      return Response.json({ error: 'unexpected' }, { status: 500 });
    };
    const { runLoginCommand } = await import('./src/npx-cli/commands/login.ts');
    const { runCloudCommand } = await import('./src/npx-cli/commands/cloud.ts');
    ${steps}
    console.log('TRIAL_POSTS=' + trialPosts);
  `;
  const result = Bun.spawnSync([process.execPath, '--eval', script], {
    cwd: process.cwd(),
    env: { ...process.env, CLAUDE_MEM_DATA_DIR: dataDir, CLAUDE_MEM_TELEMETRY: '0' },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const output = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
  const marked = output.match(/TRIAL_POSTS=(\d+)/);
  return { exitCode: result.exitCode, output, trialPosts: marked ? Number(marked[1]) : -1 };
}

it('signs in from the terminal and stores the trial the way the installer stores a ready pairing', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'agent-login-'));
  try {
    const wrong = run(dataDir, `
      let code = await runLoginCommand(['--email', 'ada@example.com']);
      if (code !== 0) throw new Error('email exit ' + code);
      code = await runLoginCommand(['--code', '123456']);
      if (code !== 0) throw new Error('code exit ' + code);
      code = await runCloudCommand(['trial', '--approve-code', 'ZZZZ-ZZZZ']);
      if (code !== 7) throw new Error('wrong approval exit ' + code);
      code = await runCloudCommand(['trial', '--approve-code', ${JSON.stringify(userCode)}]);
      if (code !== 0) throw new Error('trial exit ' + code);
    `);
    expect(wrong.exitCode, wrong.output).toBe(0);
    expect(wrong.trialPosts).toBe(1);
    expect(wrong.output).toContain('Sign in at cmem.ai: https://cmem.ai/login');
    expect(wrong.output).toContain(`Device code (the human reads this): ${userCode}`);
    expect(wrong.output).toContain('A sign-in code was sent to that email.');
    expect(wrong.output).toContain('Signed in. The trial has not started.');
    expect(wrong.output).toContain('The trial was not started.');
    expect(wrong.output).toContain('Cloud Sync trial is on for this machine.');
    expect(wrong.output).not.toContain(secret);
    expect(wrong.output).not.toContain(accessToken);
    const settings = JSON.parse(readFileSync(join(dataDir, 'settings.json'), 'utf8'));
    expect(settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN).toBe(setupToken);
    expect(settings.CLAUDE_MEM_CLOUD_SYNC_USER_ID).toBe('user_123');
    expect(settings.CLAUDE_MEM_PRO_PLAN).toBe('cloud_sync');
    expect(existsSync(join(dataDir, 'agent-pairing.json'))).toBe(false);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

it('does not say a code was sent when the address is suppressed', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'agent-login-suppressed-'));
  try {
    const script = `
      globalThis.fetch = async (url) => {
        if (String(url).endsWith('/api/installer/oauth/start')) return Response.json(${JSON.stringify(startBody)});
        if (String(url).endsWith('/api/agent/signup/email')) return Response.json({ error: 'email_suppressed', origin: 'manual' }, { status: 409 });
        return Response.json({ error: 'unexpected' }, { status: 500 });
      };
      const { runLoginCommand } = await import('./src/npx-cli/commands/login.ts');
      process.exitCode = await runLoginCommand(['--email', 'ada@example.com']);
    `;
    const result = Bun.spawnSync([process.execPath, '--eval', script], {
      cwd: process.cwd(),
      env: { ...process.env, CLAUDE_MEM_DATA_DIR: dataDir, CLAUDE_MEM_TELEMETRY: '0' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const output = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
    expect(result.exitCode, output).toBe(2);
    expect(output.toLowerCase()).not.toContain('code was sent');
    expect(output).toContain('manual block');
    expect(output).toContain('Sign in at cmem.ai:');
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
