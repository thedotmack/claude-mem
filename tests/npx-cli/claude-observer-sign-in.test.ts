import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeObserverGapLines, signedOutObserverDetail, type ClaudeObserverGap } from '../../src/npx-cli/install/claude-observer-sign-in.js';

// The check reads HOME, the data dir and PATH the way the worker does, so each
// case runs it in a fresh process against a stand-in `claude` that answers
// `auth status` as the real CLI does: signed in when it can see a key or login.
const SHELL_KEY = 'sk-ant-test-key-that-must-stay-in-the-shell';
const root = mkdtempSync(join(tmpdir(), 'claude-observer-sign-in-'));
const home = join(root, 'home');
const data = join(root, 'data');
const bin = join(root, 'bin');
const askedLog = join(root, 'asked.json');
const windows = process.platform === 'win32';

afterAll(() => rmSync(root, { recursive: true, force: true }));

function installFakeClaude(authStatus = 'by-credentials'): void {
  const file = join(bin, 'claude');
  writeFileSync(file, `#!${process.execPath}
const { existsSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('2.1.358 (Claude Code)'); process.exit(0); }
const configDir = process.env.CLAUDE_CONFIG_DIR || join(process.env.HOME, '.claude');
writeFileSync(${JSON.stringify(askedLog)}, JSON.stringify({ args, key: process.env.ANTHROPIC_API_KEY ?? null }));
if (${JSON.stringify(authStatus)} === 'unreadable') { console.log('unknown command'); process.exit(1); }
const loggedIn = Boolean(process.env.ANTHROPIC_API_KEY) || existsSync(join(configDir, '.credentials.json'));
console.log(JSON.stringify({ loggedIn, authMethod: loggedIn ? 'api_key' : 'none' }));
process.exit(loggedIn ? 0 : 1);
`);
  chmodSync(file, 0o755);
}

function readGap(env: Record<string, string> = {}, ask = 'findClaudeObserverGap'): ClaudeObserverGap | null {
  const child = Bun.spawnSync({
    cmd: [process.execPath, '-e', `
      const { ${ask} } = await import(${JSON.stringify(join(import.meta.dir, '../../src/npx-cli/install/claude-observer-sign-in.ts'))});
      console.log('GAP=' + JSON.stringify(await ${ask}()));
    `],
    env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, CLAUDE_MEM_DATA_DIR: data, ...env },
    stdout: 'pipe', stderr: 'pipe',
  });
  const answer = /^GAP=(.*)$/m.exec(child.stdout.toString());
  if (!answer) throw new Error(child.stderr.toString() || child.stdout.toString());
  return JSON.parse(answer[1]);
}

const findGap = (env?: Record<string, string>) => readGap(env)?.kind ?? null;
const LOGIN = JSON.stringify({ claudeAiOauth: { accessToken: 'fake-login', refreshToken: 'fake', expiresAt: 4_102_444_800_000 } });

function filesUnder(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true, recursive: true })
    .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name));
}

describe.skipIf(windows)('findClaudeObserverGap', () => {
  beforeEach(() => {
    for (const directory of [home, data, bin]) {
      rmSync(directory, { recursive: true, force: true });
      mkdirSync(directory, { recursive: true });
    }
    rmSync(askedLog, { force: true });
    mkdirSync(join(home, '.claude'));
    installFakeClaude();
  });

  it('finds the gap when the only key is in the shell, and copies that key nowhere', () => {
    expect(findGap({ ANTHROPIC_API_KEY: SHELL_KEY })).toBe('signed-out');
    const asked = JSON.parse(readFileSync(askedLog, 'utf8'));
    expect(asked).toEqual({ args: ['--setting-sources=', 'auth', 'status', '--json'], key: null });
    for (const file of [...filesUnder(home), ...filesUnder(data)]) {
      expect(readFileSync(file, 'utf8')).not.toContain(SHELL_KEY);
    }
    expect(existsSync(join(data, '.env'))).toBe(false);
  });

  it('is satisfied by a key in ~/.claude-mem/.env', () => {
    writeFileSync(join(data, '.env'), 'ANTHROPIC_API_KEY=sk-ant-from-env-file\n');
    expect(findGap()).toBeNull();
    expect(JSON.parse(readFileSync(askedLog, 'utf8')).key).toBe('sk-ant-from-env-file');
  });

  it('is satisfied by a Claude Code login, also when transcripts are kept in another directory', () => {
    writeFileSync(join(home, '.claude', '.credentials.json'), LOGIN);
    expect(findGap()).toBeNull();
    writeFileSync(join(data, 'settings.json'), JSON.stringify({ CLAUDE_MEM_OBSERVER_CLAUDE_CONFIG_DIR: join(root, 'transcripts') }));
    expect(findGap()).toBeNull();
  });

  it('counts a login only the worker can hand over, which Claude Code itself did not count', () => {
    writeFileSync(join(data, 'settings.json'), JSON.stringify({ CLAUDE_MEM_OBSERVER_CLAUDE_CONFIG_DIR: join(root, 'transcripts') }));
    expect(findGap({ CLAUDE_CODE_OAUTH_TOKEN: 'opaque-headless-token' })).toBeNull();
    expect(findGap()).toBe('signed-out');
  });

  it('does not judge what the worker may have and this terminal does not', () => {
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ env: { CLAUDE_CODE_USE_BEDROCK: '1' } }));
    expect(findGap()).toBeNull();
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ env: { ANTHROPIC_API_KEY: SHELL_KEY } }));
    expect(findGap()).toBe('signed-out');
    writeFileSync(join(data, 'settings.json'), JSON.stringify({ CLAUDE_MEM_OBSERVER_ACCOUNT: 'session' }));
    expect(findGap()).toBeNull();
  });

  it('only reads: no settings file is created or migrated', () => {
    findGap();
    expect(existsSync(join(data, 'settings.json'))).toBe(false);
    const legacy = JSON.stringify({ env: { CLAUDE_MEM_PROVIDER: 'claude' } });
    writeFileSync(join(data, 'settings.json'), legacy);
    findGap();
    expect(readFileSync(join(data, 'settings.json'), 'utf8')).toBe(legacy);
  });

  it('is sure of another login only when it finds one, so a saved key is never cleared on a guess', () => {
    const another = () => readGap({}, 'hasClaudeLoginBesidesEnvFile') as unknown as boolean;
    writeFileSync(join(data, '.env'), 'ANTHROPIC_API_KEY=sk-ant-from-env-file\n');
    expect(another()).toBe(false);
    installFakeClaude('unreadable');
    expect(another()).toBe(false);
    installFakeClaude();
    writeFileSync(join(home, '.claude', '.credentials.json'), LOGIN);
    expect(another()).toBe(true);
  });

  it('names the profile the observer uses and a gateway when there is one', () => {
    const profile = join(root, 'work-profile');
    writeFileSync(join(data, 'settings.json'), JSON.stringify({ CLAUDE_MEM_CLAUDE_CONFIG_DIR: profile }));
    writeFileSync(join(home, '.claude', '.credentials.json'), LOGIN);
    expect(readGap({ ANTHROPIC_BASE_URL: 'https://gateway.example.test' })).toEqual({
      kind: 'signed-out', loginCommand: `CLAUDE_CONFIG_DIR="${profile}" claude auth login`, usesGateway: true,
    });
  });

  it('does not ask when a gateway or a setup token is configured', () => {
    writeFileSync(join(data, '.env'), 'ANTHROPIC_BASE_URL=http://127.0.0.1:4000\n');
    expect(findGap()).toBeNull();
    writeFileSync(join(data, '.env'), 'CLAUDE_CODE_OAUTH_TOKEN=opaque-setup-token\n');
    expect(findGap()).toBeNull();
    expect(existsSync(askedLog)).toBe(false);
  });

  it('stays quiet when Claude Code gives no readable answer', () => {
    installFakeClaude('unreadable');
    expect(findGap()).toBeNull();
    expect(existsSync(askedLog)).toBe(true);
  });

  it('says when Claude Code is missing', () => {
    rmSync(join(bin, 'claude'));
    expect(findGap()).toBe('no-claude-code');
    installFakeClaude();
    writeFileSync(join(data, 'settings.json'), JSON.stringify({ CLAUDE_CODE_PATH: join(bin, 'gone') }));
    expect(findGap()).toBe('claude-path-missing');
  });
});

describe('claudeObserverGapLines', () => {
  const gap = (kind: ClaudeObserverGap['kind'], usesGateway = false): ClaudeObserverGap => ({ kind, loginCommand: 'claude auth login', usesGateway });
  const settingsUrl = 'http://127.0.0.1:37777/viewer#/settings';

  it('names every way out and how to check it', () => {
    const text = claudeObserverGapLines(gap('signed-out'), settingsUrl).join('\n');
    for (const part of ['claude auth login', 'ANTHROPIC_API_KEY=<your key>', settingsUrl, 'npx claude-mem restart', 'npx claude-mem doctor']) {
      expect(text).toContain(part);
    }
  });

  it('points at installing Claude Code when it is missing', () => {
    expect(claudeObserverGapLines(gap('no-claude-code'), settingsUrl).join('\n')).toContain('npm install -g @anthropic-ai/claude-code');
  });

  it('never sends a gateway key to Anthropic', () => {
    for (const text of [claudeObserverGapLines(gap('signed-out', true), settingsUrl).join('\n'), signedOutObserverDetail(gap('signed-out', true))]) {
      expect(text).toContain('ANTHROPIC_BASE_URL');
      expect(text).not.toContain('ANTHROPIC_API_KEY=');
    }
  });
});
