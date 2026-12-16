import { expect, test } from 'bun:test';
import { buildAgentView } from '../../../src/services/work-view/agent-view.mjs';
import { buildHumanRequests } from '../../../src/services/work-view/request-projection.mjs';
import { NOW, promptWindow } from '../../fixtures/work-view-prompt-window.js';

test('resolves agent ownership without rescanning the default SQLite session window for every request', () => {
  const window = promptWindow();
  try {
    const records = window.read();
    const view = buildAgentView(window.state, records, { now: NOW, localFiles: false });
    expect(records.sessions).toHaveLength(600);
    expect(records.prompts).toHaveLength(12000);
    expect(records.observations).toHaveLength(300);
    const expected = buildHumanRequests(view, records, { localFiles: false });
    let ownershipReads = 0;
    // Count reads on the real public projection, keeping its values intact.
    // A scan per request is deterministic here; elapsed-time gates are not.
    for (const agent of view.agents) for (const field of ['id', 'sessionId']) {
      const value = agent[field];
      Object.defineProperty(agent, field, {
        enumerable: true, configurable: true,
        get() { ownershipReads++; return value; },
      });
    }
    const actual = buildHumanRequests(view, records, { localFiles: false });
    const projectionReads = ownershipReads;
    expect(actual).toEqual(expected);
    expect(actual.humanRequests).toHaveLength(600);
    expect(actual.humanRequests.filter((request: any) => request.items.length === 0)).toHaveLength(450);
    expect(actual.humanRequests.every((request: any) => request.agentIds.length === 1)).toBe(true);
    expect(projectionReads).toBeLessThan(view.agents.length * 20);
  } finally { window.database.close(); }
});

test('keeps recent activity replacements, equal-time order and same-agent source ownership', () => {
  const window = promptWindow(2);
  try {
    const records = window.read();
    const view = buildAgentView(window.state, records, { now: NOW, localFiles: false });
    const [first, second] = view.agents;
    for (const agent of view.agents) for (const activity of agent.activity) activity.atEpoch = NOW;
    const replacement = { ...first.activity[0], agentGroupId: first.id, title: 'newer copy of the same evidence', atEpoch: NOW };
    // The other agent has an identically named source; it must stay separate.
    second.activity[0].id = replacement.id;
    second.work[0].sourceRefs = [{ kind: replacement.sourceRef.kind, id: replacement.sourceRef.id }];
    view.recentActivity = [replacement, { ...first.activity[1], agentGroupId: 'unloaded-agent' }];
    const before = JSON.stringify(view);
    const render = () => buildHumanRequests(view, records, { localFiles: false });
    const result = render();
    for (const agent of view.agents) {
      const request = result.humanRequests.find((row: any) => row.agentIds.includes(agent.id));
      expect(request.activity.map((row: any) => row.id)).toEqual(agent.activity.map((row: any) => row.id));
      expect(request.activity.every((row: any) => row.agentId === agent.id)).toBe(true);
    }
    const request = result.humanRequests.find((row: any) => row.agentIds.includes(first.id));
    expect(request.activity[0].title).toBe(replacement.title);
    expect(request.activity).toHaveLength(2);
    expect(JSON.stringify(view)).toBe(before);
    first.activity.splice(0, 1);
    view.recentActivity = [];
    const refreshed = render().humanRequests.find((row: any) => row.agentIds.includes(first.id));
    expect(refreshed.activity).toHaveLength(1);
    expect(refreshed.activity[0].id).toBe(first.activity[0].id);
  } finally { window.database.close(); }
});

test('preserves agent order for grouped prompt-only sessions', () => {
  const window = promptWindow(3);
  try {
    window.database.exec('DELETE FROM observations');
    const records = window.read();
    const view = buildAgentView(window.state, records, { now: NOW, localFiles: false });
    view.agents.reverse();
    const keys = records.sessions.map((session: any) => JSON.stringify(['conversation', session.platform_source, session.content_session_id]));
    const ledger = { groups: { groups: { group: { title: 'One shared request', anchor: keys[0], projectRoot: 'owned-repo-0' } }, conversations: Object.fromEntries(keys.map((key: string) => [key, 'group'])), ignored: {} } };
    const result = buildHumanRequests(view, records, { localFiles: false, ledger });
    expect(result.humanRequests).toHaveLength(1);
    expect(result.humanRequests[0].items).toHaveLength(0);
    expect(result.humanRequests[0].agentIds).toEqual(view.agents.map((agent: any) => agent.id));
  } finally { window.database.close(); }
});
