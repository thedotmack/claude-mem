// Run with: bun scripts/bench-request-agent-lookups.ts
// Uses the default native SQLite reader window; no limits are inflated.
import { createHash } from 'node:crypto';
import { buildAgentView } from '../src/services/work-view/agent-view.mjs';
import { buildHumanRequests } from '../src/services/work-view/request-projection.mjs';
import { NOW, promptWindow } from '../tests/fixtures/work-view-prompt-window.js';

const window = promptWindow();
const records = window.read();
const view = buildAgentView(window.state, records, { now: NOW });
const render = () => buildHumanRequests(view, records, { localFiles: false });
const expected = render();
for (let i = 0; i < 20; i++) render();
const timings: number[] = [];
for (let i = 0; i < 100; i++) {
  const start = performance.now();
  render();
  timings.push(performance.now() - start);
}
timings.sort((a, b) => a - b);
let ownershipReads = 0;
for (const agent of view.agents) for (const field of ['id', 'sessionId']) {
  const value = agent[field];
  Object.defineProperty(agent, field, { enumerable: true, configurable: true, get() { ownershipReads++; return value; } });
}
const actual = render();
console.log(JSON.stringify({
  sessions: records.sessions.length,
  prompts: records.prompts.length,
  work: view.agents.flatMap((agent: any) => agent.work).length,
  activity: view.agents.flatMap((agent: any) => agent.activity).length,
  agents: view.agents.length,
  requests: actual.humanRequests.length,
  ownershipReads,
  medianMs: timings[50],
  p95Ms: timings[95],
  equivalent: JSON.stringify(actual) === JSON.stringify(expected),
  sha256: createHash('sha256').update(JSON.stringify(actual)).digest('hex'),
}, null, 2));
window.database.close();
