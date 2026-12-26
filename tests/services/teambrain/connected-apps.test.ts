import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { Database } from 'bun:sqlite';
import { connectedApps, desktopConnectorNames, readLocalProjectStats, registeredServers } from '../../../src/services/teambrain/connected-apps.js';

const SLACK = '079af4b6-e7ac-4b50-ad43-f74c59bcca56';
const GRANOLA = '1ca9ae3b-177e-4d53-a8a8-64c3f259ca22';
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
    expect([...new Set(found.map(server => server.name))].sort()).toEqual([SLACK, 'claude.ai Notion', 'figma', 'jira', 'linear', 'my notes', 'sentry', 'stripe']);
    expect(JSON.stringify(found)).not.toContain(SECRET);
  });

  it('reads names from Gemini, Kiro and both OpenCode config forms', () => {
    put('.gemini/settings.json', { mcpServers: { github: server } });
    put('.kiro/settings/mcp.json', { mcpServers: { grafana: server } });
    put('.config/opencode/opencode.json', { mcp: { linear: server, servers: { notion: server } } });
    expect(registeredServers(sources()).map(server => server.name)).toEqual(['github', 'grafana', 'linear', 'notion']);
  });

  it('survives files that are missing, broken or the wrong shape', () => {
    expect(registeredServers(sources())).toEqual([]);
    put('.claude.json', '{broken');
    put('.cursor/mcp.json', { mcpServers: ['jira'] });
    put(`${DESKTOP}/local_1.json`, []);
    put(`${DESKTOP}/local_2.json`, { remoteMcpServersConfig: [null, { uuid: 4, name: 'x' }] });
    expect(registeredServers(sources())).toEqual([]);
  });

  it('takes a connector\'s newest name', () => {
    const old = put(`${DESKTOP}/local_1.json`, { remoteMcpServersConfig: [{ uuid: SLACK, name: 'Old name' }] });
    utimesSync(old, 1, 1);
    put(`${DESKTOP}/local_2.json`, { remoteMcpServersConfig: [{ uuid: SLACK.toUpperCase(), name: 'Slack' }] });
    expect(desktopConnectorNames(sources()).get(SLACK)).toBe('Slack');
  });
});

describe('the account each app is connected through', () => {
  it('names the signed-in account for its connectors, never for an app set up on this computer', () => {
    put('.claude.json', { oauthAccount: { accountUuid: 'acct-1', emailAddress: 'me@example.com', displayName: SECRET },
      mcpServers: { sentry: server }, claudeAiMcpEverConnected: ['claude.ai Notion'] });
    put('work/.claude.json', { oauthAccount: { accountUuid: 'acct-2', emailAddress: 'work@example.com' }, claudeAiMcpEverConnected: ['claude.ai Notion'] });
    put('Library/Application Support/Claude/claude-code-sessions/acct-2/w/local_1.json', { remoteMcpServersConfig: [{ uuid: SLACK, name: 'Slack' }] });
    put('Library/Application Support/Claude/claude-code-sessions/acct-gone/w/local_2.json', { remoteMcpServersConfig: [{ uuid: GRANOLA, name: 'Granola' }] });
    const found = { ...sources(), env: { CLAUDE_CONFIG_DIR: join(home, 'work') } };
    const apps = connectedApps(registeredServers(found), [], desktopConnectorNames(found));
    expect(Object.fromEntries(apps.map(app => [app.key, [app.accounts, app.local]]))).toEqual({
      notion: [['me@example.com', 'work@example.com'], false],
      slack: [['work@example.com'], false],
      granola: [[], false],
      sentry: [[], true],
    });
    expect(JSON.stringify(apps)).not.toContain(SECRET);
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
    expect(connectedApps([{ name: 'Linear', local: true }, { name: 'claude.ai Granola', local: false }], used, new Map([[SLACK, 'Slack']]))).toEqual([
      { key: 'linear', label: 'Linear', projects: ['acme-web', 'acme-api'], accounts: [], local: true },
      { key: 'slack', label: 'Slack', projects: ['acme-web'], accounts: [], local: false },
      { key: 'granola', label: 'Granola', projects: [], accounts: [], local: false },
    ]);
  });

  it('keeps distinct org/repo slugs separate while folding legacy claude-mem worktrees', () => {
    const used = [
      { project: 'acme/web', toolName: 'mcp__linear__get', lastUsedAt: 40 },
      { project: 'acme/api', toolName: 'mcp__linear__list', lastUsedAt: 30 },
      { project: 'acme/web/wt-1', toolName: 'mcp__linear__list', lastUsedAt: 20 },
      { project: 'thedotmack/claude-mem/topic', toolName: 'mcp__linear__get', lastUsedAt: 10 },
    ];
    expect(connectedApps([{ name: 'Linear', local: true }], used, new Map())).toEqual([
      { key: 'linear', label: 'Linear', projects: ['acme/web', 'acme/api', 'claude-mem'], accounts: [], local: true },
    ]);
  });
});

describe('readLocalProjectStats', () => {
  it('counts notes per project, and says nothing when the counts cannot be read', () => {
    const db = new Database(':memory:');
    const read = () => readLocalProjectStats(db as unknown as Parameters<typeof readLocalProjectStats>[0]);
    try {
      expect(read()).toBeUndefined();
      db.run('CREATE TABLE observations (project TEXT, created_at_epoch INTEGER)');
      db.run("INSERT INTO observations VALUES ('web', 1700000000000), ('web', 1700000001000), ('api', 1700000000500), ('', 1)");
      expect(read()).toEqual({
        web: { observationCount: 2, lastObservedAt: 1700000001000 },
        api: { observationCount: 1, lastObservedAt: 1700000000500 },
      });
    } finally {
      db.close();
    }
  });
});
