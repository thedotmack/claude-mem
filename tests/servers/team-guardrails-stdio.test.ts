import { expect, it } from 'bun:test';
import express from 'express';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { TeamBrainRoutes } from '../../src/services/worker/http/routes/TeamBrainRoutes.js';
import { TeamSharingRoutes } from '../../src/services/worker/http/routes/TeamSharingRoutes.js';
import { MOCK_SEAT_SETUP_TOKEN, MOCK_SEAT_USER_ID, MOCK_TEAM, startTeamBrainMock } from '../helpers/teambrain-mock-server.js';

it('previews an actual checkout over MCP, saves only the confirmed team and shows the rule in sharing', async () => {
  const hub = await startTeamBrainMock();
  Object.assign(hub.state.teams[0], { guardrails: null, broadcasting: true, projects: ['proj-a'] });
  hub.state.teams.push({ ...hub.state.teams[0], id: 'other', name: 'Other team' });
  const dir = mkdtempSync(join(tmpdir(), 'guardrails-'));
  const settings = {
    CLAUDE_MEM_TEAMBRAIN_URL: hub.origin, CLAUDE_MEM_TEAMBRAIN_TEAM_ID: MOCK_TEAM.id,
    CLAUDE_MEM_CLOUD_SYNC_TOKEN: MOCK_SEAT_SETUP_TOKEN, CLAUDE_MEM_CLOUD_SYNC_USER_ID: MOCK_SEAT_USER_ID,
  };
  const app = express();
  app.use(express.json());
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
  new TeamBrainRoutes(() => settings, undefined, undefined, async (user, include) => {
    expect(user).toBe(MOCK_SEAT_USER_ID);
    return { accountsRequested: include, syncedAgentCount: 2 };
  }).setupRoutes(app);
  new TeamSharingRoutes(() => settings, () => ({ projects: [], registered: [], used: [], connectorNames: new Map() })).setupRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const { port } = server.address() as { port: number };
  const origin = 'http://127.0.0.1:' + port;
  const client = new Client({ name: 'guardrails-fixture', version: '1' });
  try {
    execFileSync('git', ['init', '-q', dir]);
    execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', 'git@github.com:org/repo.git']);
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [join(import.meta.dir, '../../src/servers/mcp-server.ts')],
      cwd: dir, stderr: 'ignore', env: {
        ...settings, CLAUDE_MEM_DATA_DIR: dir, CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
        CLAUDE_MEM_WORKER_PORT: String(port), CLAUDE_MEM_RUNTIME: 'worker', CLAUDE_MEM_WORKER_AUTOSTART: 'false',
      },
    }));
    const tools = (await client.listTools()).tools;
    expect(tools.find(t => t.name === 'team_guardrails')?.annotations?.readOnlyHint).toBe(true);
    expect(tools.find(t => t.name === 'team_set_guardrails')?.annotations?.readOnlyHint).toBe(false);
    expect(tools.find(t => t.name === 'team_connections')?.annotations?.readOnlyHint).toBe(true);
    expect(tools.find(t => t.name === 'team_backfill')?.annotations?.readOnlyHint).toBe(false);
    const call = async (args: Record<string, unknown>, save: boolean | string = false) => {
      const response = await client.callTool({ name: typeof save === 'string' ? save : save ? 'team_set_guardrails' : 'team_guardrails', arguments: args }) as CallToolResult;
      const text = response.content.flatMap(c => c.type === 'text' ? [c.text] : []).join('');
      return response.isError ? { error: text } : JSON.parse(text);
    };
    expect(await call({}, 'team_connections')).toMatchObject({ accountsRequested: false, syncedAgentCount: 2 });
    expect(await call({ include_accounts: true }, 'team_connections')).toMatchObject({ accountsRequested: true });
    expect(hub.requests).toHaveLength(0);
    expect((await call({})).teams).toHaveLength(2);
    const team_id = MOCK_TEAM.id;
    const rule = { projects: [], repositories: ['github.com/org/*'] };
    const proposal = await call({ team_id, rule });
    expect(proposal).toMatchObject({ current: null, matches: true, saved: false, enrolled: false, checkout: { repository: 'github.com/org/repo' } });
    const { preview_id } = proposal;
    const pause = { projects: [], repositories: [] };
    expect((await call({ team_id, rule: { ...rule, repositories: ['*'] } })).error).toBeTruthy();
    expect((await call({ team_id: 'missing', rule })).error).toBeTruthy();
    expect((await call({ team_id: 'other', rule, preview_id }, true)).error).toBeTruthy();
    expect((await call({ team_id, rule: pause, preview_id }, true)).error).toBeTruthy();
    expect((await call({ team_id })).current).toBeNull();
    expect(await call({ team_id, rule, preview_id }, true)).toMatchObject({ saved: true, current: rule });
    expect((await call({ team_id, rule, preview_id }, true)).error).toBeTruthy();
    expect((await call({ team_id: 'other' })).current).toBeNull();
    const sharing = await (await fetch(origin + '/api/teambrain/sharing')).json();
    expect(sharing.guardrails).toEqual(rule);
    const backfill = (args: Record<string, unknown> = {}) => call({ team_id, days: 90, ...args }, 'team_backfill');
    hub.state.history = [
      { id: 'accepted', environment: null, repository: 'github.com/org/repo' },
      { id: 'wrong', environment: null, repository: 'github.com/org-other/repo' },
      { id: 'unknown', environment: 'org', repository: null },
    ];
    const plan = await backfill();
    expect(plan).toMatchObject({ applied: false, allowedDays: 90, rule });
    expect((await backfill({ days: 89, preview_id: plan.preview_id })).error).toBeTruthy();
    expect(hub.state.copied.size).toBe(0);
    expect(await backfill({ preview_id: plan.preview_id })).toMatchObject({ applied: true, copied: 1 });
    expect([...hub.state.copied]).toEqual(['accepted']);
    expect(await backfill({ preview_id: plan.preview_id })).toMatchObject({ copied: 0 });
    const next = await call({ team_id, rule: pause });
    expect(await call({ team_id, rule: pause, preview_id: next.preview_id }, true)).toMatchObject({ matches: false, saved: true });
    expect((await backfill({ preview_id: plan.preview_id })).error).toBeTruthy();
    expect(hub.requestsTo('/api/teambrain/cli/backfill')).toHaveLength(0);
    expect(hub.requestsTo('/api/teambrain/cli/guardrails/backfill')).toHaveLength(2);
    expect(hub.requestsTo('/api/teambrain/cli/guardrails').map(r => r.body)).toEqual([
      { team_id, rule, expected_revision: 0 }, { team_id, rule: pause, expected_revision: 1 },
    ]);
    // Simulate a write on a different device. The local worker has no authoritative copy.
    hub.state.teams[0].guardrails = { revision: 3, since: Date.now(), rule };
    expect((await call({ team_id })).current).toEqual(rule);
    expect((await backfill({ preview_id: plan.preview_id })).error).toBeTruthy();
    delete hub.state.teams[0].guardrails;
    expect((await call({ team_id })).error).toBeTruthy();
    expect((await backfill()).error).toBeTruthy();
    expect((await fetch(origin + '/api/teambrain/connections', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://example.invalid' }, body: '{}',
    })).status).toBe(403);
    expect((await fetch(origin + '/api/teambrain/guardrails/save', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://example.invalid' }, body: '{}',
    })).status).toBe(403);
  } finally {
    await client.close();
    server.closeAllConnections();
    server.close();
    await hub.stop();
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);
