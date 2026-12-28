import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderContextFromRows } from '../../../../src/services/context/ContextBuilder.js';
import { CONTEXT_OUTPUT_LIMIT } from '../../../../src/services/context/ContextBudget.js';
import { loadContextConfig } from '../../../../src/services/context/ContextConfigLoader.js';
import type { ContextRenderRequest } from '../../../../src/services/context/ContextReadProtocol.js';
import { MATCHED_RULES_HEADING, STANDING_RULES_HEADING } from '../../../../src/services/context/RulesContextRenderer.js';
import { ModeManager } from '../../../../src/services/domain/ModeManager.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { projectsQueryValues } from '../../../../src/shared/project-list.js';
import { SearchRoutes } from '../../../../src/services/worker/http/routes/SearchRoutes.js';

/** A checkout only the client's computer has. */
const REMOTE_CWD = '/only/on/the/client/web';

const observations = Array.from({ length: 50 }, (_, index) => ({
  id: 1000 + index, memory_session_id: 'm', type: 'bugfix', title: `Observation ${index} `.padEnd(160, 'x'), subtitle: '', narrative: '',
  facts: '[]', concepts: '[]', files_read: '[]', files_modified: '[]', discovery_tokens: 10, project: 'org/web',
  created_at: new Date(1765500000000 - index * 6e5).toISOString(), created_at_epoch: 1765500000000 - index * 6e5,
})) as any;

/** The real renderer over fixed rows, so a test sees the block an agent gets. */
const reader = {
  render: async ({ context, forHuman }: ContextRenderRequest) =>
    renderContextFromRows({ observations, summaries: [] }, context, forHuman, { config: loadContextConfig(), cwd: '/x' }),
  workState: async () => [],
  hasObservations: async () => true,
  readKeys: async ({ projects }: { projects: string[] }) => projects,
  projectsForCwd: async () => ['web'],
};

describe('saved rules over HTTP', () => {
  let store: SessionStore;
  let server: ReturnType<express.Express['listen']>;
  let base: string;
  let checkout: string;
  const recorded: string[] = [];

  beforeEach(async () => {
    ModeManager.getInstance().loadMode('code');
    recorded.length = 0;
    checkout = mkdtempSync(join(tmpdir(), 'saved-rules-'));
    store = new SessionStore(':memory:');
    const cache = {
      recordLiveRender: async (_keys: unknown, render: { body: string }) => { recorded.push(render.body); },
      warmVariant: async () => { recorded.push('warmed'); },
      removalGenerationNow: () => 0,
    };
    const app = express();
    app.use(express.json());
    new SearchRoutes({ getSessionStore: () => store } as any, cache as any, null, reader as any).setupRoutes(app);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    delete process.env.CLAUDE_MEM_RULES_INJECT_MODE;
    delete process.env.CLAUDE_MEM_RULES_STATIC_MAX_CHARS;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    store.close();
    rmSync(checkout, { recursive: true, force: true });
  });

  function save(id: string, fields: { then: string; when?: string; scope_tier?: string; scope_name?: string; status?: string }): void {
    const now = Date.now();
    store.db.prepare("INSERT INTO work_state_entries(project, list_name, fields, created_at, created_at_epoch) VALUES ('home', 'my-rules', ?, ?, ?)")
      .run(JSON.stringify({ task: 'Rule: ' + id, rule_id: id, status: 'on', set_by: 'owner', scope_tier: 'everywhere', when: '', ...fields }), new Date(now).toISOString(), now);
  }
  const start = async (query: Record<string, string | string[]>): Promise<string> => {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(query)) for (const one of [value].flat()) params.append(name, one);
    const response = await fetch(`${base}/api/context/inject?${params}`);
    expect(response.status).toBe(200);
    return response.text();
  };
  const ask = async (body: object): Promise<{ context: string; matchedRuleIds: string[] }> => {
    const response = await fetch(`${base}/api/context/rules`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
    return response.json() as any;
  };

  // The owner's decisions: nothing is added per prompt by default, and session start stays slim.
  it('changes no byte of any host\'s session start, and answers no prompt, unless the person turned it on', async () => {
    // Every query shape a host sends: the CLI hooks, OpenCode/Pi/OMP (cwd only),
    // Cursor (one project), the terminal preview, --full, and what a smart hook adds.
    const shapes: Record<string, string | string[]>[] = [
      ...['claude', 'codex', 'kimi', 'kiro', 'devin', 'antigravity-cli', 'mcode', 'zcode', 'windsurf', 'atomcode', 'muse-code', 'raw', 'omp', 'pi', 'opencode']
        .map(platformSource => ({ projects: 'old/web,org/web', platformSource, cwd: checkout })),
      { cwd: checkout }, { cwd: REMOTE_CWD }, { project: 'org/web' }, { projects: 'org/web', colors: 'true' }, { projects: 'org/web', full: 'true' },
      { projects: 'org/web', cwd: REMOTE_CWD, sessionId: 's', checkoutProject: ['org/web'], contextRestarted: 'true' },
    ];
    const withoutRules: string[] = [];
    for (const shape of shapes) withoutRules.push(await start(shape));
    const cachedWithoutRules = recorded.splice(0);

    save('standing', { then: 'Run the tests before every commit.' });
    save('project', { then: 'Deploy through staging.', scope_tier: 'project', scope_name: 'org/web' });
    save('conditional', { then: 'Check the tag.', when: 'releasing' });
    for (const mode of [undefined, 'file', 'off', 'yes']) {
      if (mode) process.env.CLAUDE_MEM_RULES_INJECT_MODE = mode;
      for (const [index, shape] of shapes.entries()) expect(await start(shape)).toBe(withoutRules[index]);
      // The bodies kept for the next session are the same too, and kept the same way.
      expect(recorded.splice(0)).toEqual(cachedWithoutRules);
      expect(await ask({ q: 'we are releasing, run the tests', cwd: checkout, sessionId: 's' })).toEqual({ context: '', matchedRuleIds: [] });
    }
  });

  describe('when turned on', () => {
    beforeEach(() => { process.env.CLAUDE_MEM_RULES_INJECT_MODE = 'smart'; });

    it('gives a checkout on another computer its project rules at session start, once', async () => {
      save('project', { then: 'Deploy the billing service through staging.', scope_tier: 'project', scope_name: 'org/web' });
      save('other', { then: 'Deploy the billing service by hand.', scope_tier: 'project', scope_name: 'org/other' });
      const prompt = { cwd: REMOTE_CWD, project: 'org/web', projects: ['old/web', 'org/web'], q: 'deploy the billing service now' };
      // Keys travel joined, repeated or as JSON, whichever keeps them exact.
      for (const keys of [['old/web', 'org/web'], ['old/web ', 'org/web'], ['old,web', 'org/web']]) {
        const body = await start({ projects: 'old/web,org/web', cwd: REMOTE_CWD, sessionId: 's1', checkoutProject: projectsQueryValues(keys) });
        expect(body).toContain('- [In org/web] Deploy the billing service through staging.');
        expect(body).not.toContain('by hand');
      }
      expect((await ask({ ...prompt, sessionId: 's1' })).matchedRuleIds).toEqual([]);
      // A session that never got it at the start gets it with a matching prompt.
      expect((await ask({ ...prompt, sessionId: 's2' })).matchedRuleIds).toEqual(['project']);
      // A client that resolves no keys: the folder name, as for the memory it captures.
      save('folder', { then: 'Deploy the billing service at night.', scope_tier: 'project', scope_name: 'web' });
      expect((await ask({ cwd: REMOTE_CWD, q: prompt.q })).matchedRuleIds).toEqual(['folder']);
      // A bare list could be every repository in the timeline.
      expect(await start({ projects: 'old/web,org/web', cwd: REMOTE_CWD })).not.toContain('through staging');
    });

    it('delivers a standing rule added in the middle of a session with a matching prompt', async () => {
      save('first', { then: 'Run the tests before every commit.' });
      await start({ cwd: checkout, sessionId: 's' });
      save('mid', { then: 'Run the billing export twice.' });
      expect((await ask({ cwd: checkout, q: 'run the billing export and tests before commit', sessionId: 's' })).matchedRuleIds).toEqual(['mid']);
    });

    it('sends everything again once the context was emptied, and only then', async () => {
      save('standing', { then: 'Keep the changelog short.' });
      save('conditional', { then: 'Check the tag.', when: 'releasing' });
      const release = async (extra = {}) => (await ask({ cwd: checkout, q: 'releasing the short changelog', sessionId: 's', ...extra })).matchedRuleIds;
      await start({ cwd: checkout, sessionId: 's' });
      expect(await release()).toEqual(['conditional']);
      await start({ cwd: checkout, sessionId: 's' }); // a resume keeps the context
      expect(await release()).toEqual([]);
      await start({ cwd: checkout, sessionId: 's', contextRestarted: 'true' });
      expect(await release()).toEqual(['conditional']);
      // Kimi and Kiro send the first prompt before the session-start block.
      expect((await release({ contextRestarted: true })).sort()).toEqual(['conditional', 'standing']);
      expect(await start({ cwd: checkout, sessionId: 's' })).not.toContain('Keep the changelog short.');
    });

    it('remembers nothing for a host that asks again before every model call', async () => {
      save('standing', { then: 'Keep the changelog short.' });
      save('conditional', { then: 'Check the tag.', when: 'releasing' });
      await start({ cwd: checkout, sessionId: 's' });
      const query = { cwd: checkout, q: 'releasing the short changelog', sessionId: 's', transient: true };
      expect((await ask(query)).matchedRuleIds).toEqual(['conditional']);
      expect((await ask(query)).matchedRuleIds).toEqual(['conditional']);
    });

    it('says how many rules did not fit, and offers those again with a matching prompt', async () => {
      for (let index = 0; index < 80; index++) save('r' + index, { then: `Rule ${index}: carry billing export ${index} through. `.padEnd(180, 'y') });
      const body = await start({ cwd: checkout, sessionId: 's' });
      expect(body.length).toBeLessThanOrEqual(CONTEXT_OUTPUT_LIMIT);
      expect(body).toContain('Observation 0 ');
      const shown = body.split('\n').filter(line => line.startsWith('- Rule ')).length;
      expect(shown).toBeGreaterThan(30);
      expect(body).toContain(`- ${80 - shown} more saved rules did not fit here.`);

      const matched = await ask({ cwd: checkout, q: 'run the billing export', sessionId: 's', reserveChars: 9_000 });
      expect(matched.context.length).toBeLessThanOrEqual(1_000);
      expect(matched.context).toStartWith(MATCHED_RULES_HEADING);
      expect(matched.context).toContain(`- ${80 - shown - matched.matchedRuleIds.length} more saved rules did not fit here.`);
      const rest = await ask({ cwd: checkout, q: 'run the billing export', sessionId: 's' });
      expect(rest.matchedRuleIds).toHaveLength(80 - shown - matched.matchedRuleIds.length);
      expect(rest.context).not.toContain('did not fit');
    });

    it('holds the session-start rules to the cap the person set', async () => {
      process.env.CLAUDE_MEM_RULES_STATIC_MAX_CHARS = '400';
      for (let index = 0; index < 10; index++) save('r' + index, { then: `Rule ${index}. `.padEnd(100, 'y') });
      const body = await start({ cwd: checkout });
      const section = body.slice(body.indexOf(STANDING_RULES_HEADING)).split('\n\n')[0];
      expect(section.length).toBeLessThanOrEqual(400);
      expect(section).toContain('more saved rules did not fit here');
    });

    it('never stores a block with rules for other sessions, and leaves them out when the host loads them itself', async () => {
      save('standing', { then: 'Keep the changelog short.' });
      await start({ cwd: checkout, sessionId: 's' });
      expect(recorded.splice(0)).toEqual(['warmed']);
      process.env.CLAUDE_MEM_RULES_INJECT_MODE = 'file';
      const plain = await start({ cwd: checkout });
      process.env.CLAUDE_MEM_RULES_INJECT_MODE = 'smart';
      expect(await start({ cwd: checkout, omitSavedRules: 'true' })).toBe(plain);
      expect(recorded).toEqual([recorded[0], recorded[0]]);
      expect(recorded[0]).not.toContain(STANDING_RULES_HEADING);
      // The terminal preview is for the person.
      expect(await start({ cwd: checkout, colors: 'true' })).not.toContain('Keep the changelog short.');
    });

    it('refuses another browser page', async () => {
      const response = await fetch(`${base}/api/context/rules`, {
        method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://example.org' }, body: '{"q":"x"}',
      });
      expect(response.status).toBe(403);
    });
  });
});
