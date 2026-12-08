import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { parseWebRef } from '../../src/npx-cli/install/web-ref.js';
import {
  buildInstallerOAuthStartBody,
  setInstallerSignupContext,
  startInstallerOAuthPairing,
} from '../../src/npx-cli/commands/install.js';

const REF = 'kcnnjq6q';

describe('parseWebRef', () => {
  it('keeps exactly 8 characters of the website alphabet', () => {
    for (const ok of [REF, '2qpd3hw9', 'abcdefgh', 'zzzz9999']) expect(parseWebRef(ok)).toBe(ok);
  });

  it('drops everything else without throwing', () => {
    for (const bad of [
      undefined, null, 12345678, true, '', 'kcnnjq6', 'kcnnjq6qq', 'KCNNJQ6Q',
      'kcnnjq6i', 'kcnnjq6l', 'kcnnjq6o', 'kcnnjq60', 'kcnnjq61', 'kcnn jq6', ' kcnnjq6q', 'kcnnjq6q\n',
      'a@b.co12', '../../et', [REF], { ref: REF },
    ]) expect(parseWebRef(bad)).toBeUndefined();
  });
});

describe('--ref on the install command', () => {
  it('is a known string option that only ever reaches InstallOptions through parseWebRef', () => {
    const source = readFileSync(join(import.meta.dir, '../../src/npx-cli/index.ts'), 'utf8');
    expect(source).toMatch(/\n\s+ref: \{ type: 'string' \},\n/);
    expect(source).toMatch(/webRef: parseWebRef\(flag\('ref'\)\),/);
    // A bad --ref never exits: the only process.exit calls in the parser are the existing flag checks.
    const parser = source.slice(source.indexOf('function parseInstallOptions'), source.indexOf('const HELP_AWARE_COMMANDS'));
    expect(parser).not.toMatch(/ref[^\n]*process\.exit/i);
  });
});

describe('web_ref in the sign-in start request', () => {
  it('is added only for a valid code', () => {
    expect(buildInstallerOAuthStartBody('npx-installer', 'host', { webRef: REF }))
      .toEqual({ source: 'npx-installer', device_name: 'host', web_ref: REF });
    expect(buildInstallerOAuthStartBody('npx-installer', 'host', { webRef: 'not-a-ref' }))
      .toEqual({ source: 'npx-installer', device_name: 'host' });
    expect(buildInstallerOAuthStartBody('npx-installer', 'host'))
      .toEqual({ source: 'npx-installer', device_name: 'host' });
  });

  let realFetch: typeof fetch;
  let bodies: Record<string, unknown>[];
  const env = { dnt: process.env.DO_NOT_TRACK, telemetry: process.env.CLAUDE_MEM_TELEMETRY };
  beforeEach(() => {
    realFetch = globalThis.fetch;
    bodies = [];
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response('', { status: 503 });
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    setInstallerSignupContext({});
    if (env.dnt === undefined) delete process.env.DO_NOT_TRACK; else process.env.DO_NOT_TRACK = env.dnt;
    if (env.telemetry === undefined) delete process.env.CLAUDE_MEM_TELEMETRY; else process.env.CLAUDE_MEM_TELEMETRY = env.telemetry;
  });

  it('is sent with telemetry consent and dropped without it', async () => {
    setInstallerSignupContext({ installState: 'fresh', webRef: REF });
    delete process.env.DO_NOT_TRACK;
    process.env.CLAUDE_MEM_TELEMETRY = 'on';
    await startInstallerOAuthPairing();
    process.env.DO_NOT_TRACK = '1';
    await startInstallerOAuthPairing();
    delete process.env.DO_NOT_TRACK;
    process.env.CLAUDE_MEM_TELEMETRY = 'off';
    await startInstallerOAuthPairing();

    expect(bodies[0]).toMatchObject({ install_state: 'fresh', web_ref: REF });
    expect(bodies[1]).not.toHaveProperty('web_ref');
    expect(bodies[2]).not.toHaveProperty('web_ref');
    // Consent only gates the code: the other install facts are sent as before.
    expect(bodies[1]).toMatchObject({ install_state: 'fresh' });
    expect(bodies[2]).toMatchObject({ install_state: 'fresh' });
  });

  it('never sends a code that is not the website shape, even with consent', async () => {
    delete process.env.DO_NOT_TRACK;
    process.env.CLAUDE_MEM_TELEMETRY = 'on';
    setInstallerSignupContext({ webRef: 'Robert"; DROP' });
    await startInstallerOAuthPairing();
    expect(bodies[0]).not.toHaveProperty('web_ref');
  });

  it('leaves an install without --ref unchanged', async () => {
    delete process.env.DO_NOT_TRACK;
    process.env.CLAUDE_MEM_TELEMETRY = 'on';
    setInstallerSignupContext({ installState: 'update' });
    // A fresh data dir: no telemetry.json, so no account-link consent.
    const previousDataDir = process.env.CLAUDE_MEM_DATA_DIR;
    const dataDir = mkdtempSync(join(tmpdir(), 'cmem-web-ref-'));
    process.env.CLAUDE_MEM_DATA_DIR = dataDir;
    try {
      await startInstallerOAuthPairing();
    } finally {
      if (previousDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR; else process.env.CLAUDE_MEM_DATA_DIR = previousDataDir;
      rmSync(dataDir, { recursive: true, force: true });
    }
    // No install_id: telemetry on by env alone is not account-link consent
    // (tests/telemetry/install-id.test.ts covers when it is sent).
    expect(Object.keys(bodies[0]).sort()).toEqual(['device_name', 'install_state', 'source']);
  });
});
