import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { connectedApps, desktopConnectorNames, registeredServers } from '../../../src/services/teambrain/connected-apps.js';

const SLACK = '079af4b6-e7ac-4b50-ad43-f74c59bcca56';
const SECRET = 'SECRET_MUST_NOT_LEAK';
let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'cmem-apps-home-')); });
afterEach(() => rmSync(home, { recursive: true, force: true }));

function put(path: string, body: unknown): string {
  const file = join(home, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
  return file;
}
const server = { command: 'npx', args: [SECRET], env: { TOKEN: SECRET }, url: `https://x/?k=${SECRET}`, headers: { Authorization: SECRET } };
const sources = () => ({ home, env: {}, platform: 'darwin' as const });
const DESKTOP = 'Library/Application Support/Claude/claude-code-sessions/account/workspace';

describe('connected apps registered on this computer', () => {
  it('reads names from Claude, Codex, Cursor and the desktop app, and nothing else', () => {
    put('.claude.json', { mcpServers: { linear: server }, claudeAiMcpEverConnected: ['claude.ai Notion'],
      projects: { '/code/acme': { mcpServers: { sentry: server } } } });
    put('work/.claude.json', { mcpServers: { stripe: server } });
    put('.codex/config.toml', `[mcp_servers.figma]\ncommand = "${SECRET}"\n[mcp_servers.figma.env]\nTOKEN = "${SECRET}"\n[mcp_servers."my notes"]\nurl = "x"\n[other.mcp_servers.no]\n`);
    put('.cursor/mcp.json', { mcpServers: { jira: server } });
    put(`${DESKTOP}/local_1.json`, { remoteMcpServersConfig: [{ uuid: SLACK, name: 'Slack', url: SECRET, tools: [] }] });

    const found = registeredServers({ ...sources(), env: { CLAUDE_CONFIG_DIR: join(home, 'work') } });
    expect([...found].sort()).toEqual(['Slack', 'claude.ai Notion', 'figma', 'jira', 'linear', 'my notes', 'sentry', 'stripe']);
    expect(JSON.stringify([...found])).not.toContain(SECRET);
  });

  it('survives files that are missing, broken or the wrong shape', () => {
    expect(registeredServers(sources()).size).toBe(0);
    put('.claude.json', '{broken');
    put('.cursor/mcp.json', { mcpServers: ['jira'] });
    put(`${DESKTOP}/local_1.json`, []);
    put(`${DESKTOP}/local_2.json`, { remoteMcpServersConfig: [null, { uuid: 4, name: 'x' }] });
    expect(registeredServers(sources()).size).toBe(0);
  });

  it('takes a connector\'s newest name', () => {
    const old = put(`${DESKTOP}/local_1.json`, { remoteMcpServersConfig: [{ uuid: SLACK, name: 'Old name' }] });
    utimesSync(old, 1, 1);
    put(`${DESKTOP}/local_2.json`, { remoteMcpServersConfig: [{ uuid: SLACK.toUpperCase(), name: 'Slack' }] });
    expect(desktopConnectorNames(sources()).get(SLACK)).toBe('Slack');
  });
});

describe('connected apps with the folders they were used in', () => {
  it('shows one row per app, its folders newest first, unused apps last', () => {
    const used = [
      { project: 'acme-api', toolName: 'mcp__claude_ai_Linear__list', lastUsedAt: 10 },
      { project: 'acme-web', toolName: 'mcp__linear__get', lastUsedAt: 30 },
      { project: 'Acme-Web/feature', toolName: 'mcp__linear__get', lastUsedAt: 20 },
      { project: 'acme-web', toolName: `mcp__${SLACK}__send`, lastUsedAt: 5 },
      { project: 'acme-web', toolName: 'mcp__ccd_session__mark', lastUsedAt: 50 },
      { project: '', toolName: 'mcp__granola__list', lastUsedAt: 50 },
    ];
    expect(connectedApps(['Linear', 'claude.ai Granola'], used, new Map([[SLACK, 'Slack']]))).toEqual([
      { key: 'linear', label: 'Linear', projects: ['acme-web', 'acme-api'] },
      { key: 'slack', label: 'Slack', projects: ['acme-web'] },
      { key: 'granola', label: 'Granola', projects: [] },
    ]);
  });
});
