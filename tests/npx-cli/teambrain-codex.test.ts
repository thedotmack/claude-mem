import { describe, expect, it } from 'bun:test';
import { afterTeamBrainSetup, refreshLoadedCodex, runTeamBrainCodex } from '../../src/npx-cli/commands/teambrain-codex.js';
import { mkdtempSync, readdirSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const id = '00000000-0000-4000-8000-000000000001';
const url = 'https://cmem.ai/api/mcp/workspaces/' + id + '/codex';
const name = 'teambrain-' + id;
const target = 'original-chat';
const registration = { url, enabled_tools: ['teambrain_status'], scopes: ['read:memory'] };
// Codex 0.174 reports the HTTP origin but omits the workspace path.
const legacy = {
  name: 'existing_alias', environmentId: null, pluginId: null, httpOrigin: 'https://cmem.ai',
  runtimeStatus: 'connected', authStatus: 'oAuth', serverInfo: null, serverCapabilities: null, toolListMeta: null,
  tools: { teambrain_status: { name: 'teambrain_status', inputSchema: { type: 'object' } } },
  toolsError: null, resources: [], resourceTemplates: [],
};
const connected = { ...legacy, httpUrl: url };
const project = resolve('fixture-project');

function owner(servers: object, inventory: object[] = [connected], projectServers = servers) {
  const calls: { method: string; params?: object }[] = [];
  async function request(method: string, params?: object) {
    calls.push({ method, params });
    switch (method) {
      case 'thread/loaded/list':
        return (params as {cursor?: string}).cursor ? { data: [target] } : { data: ['other'], nextCursor: 'next' };
      case 'thread/read': return { thread: { id: target, cwd: project } };
      case 'config/read':
        if ((params as {cwd?: string}).cwd === project) return { config: { mcp_servers: projectServers } };
        return { config: {mcp_servers: servers}, layers: [{name:{type:'user'}, version:'v1', config:{mcp_servers:servers}}] };
      case 'config/mcpServer/reload': return {};
      case 'config/batchWrite': return { status: 'ok' };
      case 'mcpServerStatus/list': return { data: inventory };
      default: throw Error('unexpected request ' + method);
    }
  }
  return { calls, request };
}

describe('TeamBrain setup on an existing Codex host', () => {
  it('leaves a profile with no running owner untouched and never implies verification', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-no-owner-'));
    const savedHome = process.env.CODEX_HOME;
    const log = console.log;
    const messages: string[] = [];
    try {
      process.env.CODEX_HOME = dir;
      console.log = (message: string) => { messages.push(message); };
      await afterTeamBrainSetup('https://cmem.ai', id);
      expect(messages).toHaveLength(0);
      expect(await runTeamBrainCodex([id, '--all-projects'])).toBe(1);
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain('unconfirmed');
      expect(messages[0]).not.toContain(id);
      expect(readdirSync(dir)).toHaveLength(0);
    } finally {
      if (savedHome === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = savedHome;
      console.log = log;
      rmdirSync(dir);
    }
  });

  it('uses the matching alias, reloads once and discovers in the exact chat without calling a tool', async () => {
    const { calls, request } = owner({ existing_alias: registration, unrelated: { url: url + '/other' } });
    expect(await refreshLoadedCodex(request, id, target)).toContain('now lists');
    expect(calls.map(c => c.method)).toEqual(['thread/loaded/list', 'thread/loaded/list', 'config/read',
      'config/mcpServer/reload', 'mcpServerStatus/list']);
    expect(calls.at(-1)?.params).toEqual({ threadId: target, serverName: 'existing_alias', detail: 'toolsAndAuthOnly' });
  });

  it('never acts through another owner, even when the profile is shared', async () => {
    const { calls, request } = owner({ existing_alias: registration });
    expect(await refreshLoadedCodex(request, id, 'not-loaded', true)).toContain('unconfirmed');
    expect(calls.every(c => c.method === 'thread/loaded/list')).toBe(true);
  });

  it('checks the thread project before accepting an origin-only status from Codex 0.174', async () => {
    const { calls, request } = owner({ existing_alias: registration }, [legacy]);
    const result = await refreshLoadedCodex(request, id, target);
    expect(result).toContain('now lists');
    expect(result).toContain('workspace is unverified');
    expect(calls.slice(-2)).toEqual([
      { method: 'thread/read', params: { threadId: target, includeTurns: false } },
      { method: 'config/read', params: { cwd: project, excludeOrigins: true } },
    ]);
    const expired = owner({ existing_alias: registration }, [{
      ...legacy, runtimeStatus: 'authenticationRequired', authStatus: 'unsupported', tools: {}, toolsError: 'expired',
    }]);
    expect(await refreshLoadedCodex(expired.request, id, target)).toContain('Approve read-only access');
  });

  it('rejects a matching origin when the project overrides or cannot confirm the workspace', async () => {
    for (const override of [
      {}, { existing_alias: { url: url.replace(id, '00000000-0000-4000-8000-000000000002') } },
      { existing_alias: { url: url.replace('/codex', '/cursor') } },
      { existing_alias: { ...registration, enabled: false } },
      { existing_alias: registration, other: registration },
    ]) {
      const { request } = owner({ existing_alias: registration }, [legacy], override);
      expect(await refreshLoadedCodex(request, id, target)).toContain('ambiguous');
    }
    for (const entry of [{...legacy, httpOrigin: null}, {...legacy, httpOrigin:'https://other.invalid'},
      {...legacy, httpUrl: null}, {...legacy, httpUrl:url + '?different'}, {...legacy, name:'other'},
      {...legacy, pluginId:'plugin'}, {...legacy, environmentId:'remote'}]) {
      const { calls, request } = owner({ existing_alias: registration }, [entry]);
      expect(await refreshLoadedCodex(request, id, target)).toContain('ambiguous');
      expect(calls.some(c => c.method === 'thread/read')).toBe(false);
    }
  });

  it('does not broaden project access, revive disabled entries, or repurpose other connections', async () => {
    for (const servers of [{}, {wrong:{url:url.replace('/codex','/cursor')}}, {alias:{url,enabled:false}},
      {alias:{url,disabled_tools:['teambrain_status']}}, {alias:{url,enabled_tools:['other']}},
      {a:registration,b:registration}, {other:{url:url+'?invalid'}}]) {
      const { calls, request } = owner(servers);
      await refreshLoadedCodex(request, id, target);
      expect(calls.at(-1)?.method).toBe('config/read');
    }
    const { calls, request } = owner({ [name]: { url: 'https://other.invalid' } });
    await refreshLoadedCodex(request, id, target, true);
    expect(calls.at(-1)?.method).toBe('config/read');
  });

  it('adds only the scoped status tool with an explicit all-projects choice and version check', async () => {
    const { calls, request } = owner({}, [{ ...connected, name }]);
    expect(await refreshLoadedCodex(request, id, target, true)).toContain('now lists');
    expect(calls.filter(c => c.method === 'config/batchWrite')).toEqual([{
      method: 'config/batchWrite', params: { expectedVersion:'v1', reloadUserConfig:true,
        edits: [{ keyPath:'mcp_servers.' + name, mergeStrategy:'upsert', value: registration }] },
    }]);
    expect(calls.some(c => c.method === 'config/mcpServer/reload')).toBe(false);
  });

  it('never mistakes a queued reload, expired login or mismatched workspace for a successful status call', async () => {
    for (const inventory of [[{...connected, runtimeStatus:'authenticationRequired'}],
      [{...connected,httpUrl:url.replace('/codex','/cursor')}], [connected, connected]]) {
      const { request } = owner({ existing_alias: registration }, inventory);
      expect(await refreshLoadedCodex(request, id, target)).not.toMatch(/now lists|TeamBrain verified/);
    }
    const { calls, request } = owner({ existing_alias: registration });
    expect(await refreshLoadedCodex(request, id)).toContain('accepted the refresh');
    expect(calls.at(-1)?.method).toBe('config/mcpServer/reload');
  });

  it('rejects malformed workspace input before contacting Codex', async () => {
    const { calls, request } = owner({});
    for (const value of [id+'?token=invalid', id+'/cursor', 'other']) await refreshLoadedCodex(request, value, target, true);
    expect(calls).toHaveLength(0);
  });
});
