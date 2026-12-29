// Pure aggregates. Never serialize session, prompt or observation identifiers.
import { storyOf } from './story.mjs';
export const kinds = ['discovery', 'change', 'feature', 'decision', 'bugfix', 'refactor'];
const emptyCounts = () => Object.fromEntries(kinds.map((k) => [k, 0]));
// Session labels describe capture, not a model, an account or time spent.
// Unknown sources may be private names. Do not pass them through to HTML.
const tools = new Map(Object.entries({
  claude: 'Claude Code', 'claude-code': 'Claude Code', codex: 'Codex', 'codex-cli': 'Codex',
  'grok-build': 'Grok Build', 'grok-bot': 'Grok Bot', cursor: 'Cursor', devin: 'Devin',
  opencode: 'OpenCode', qoder: 'Qoder', gemini: 'Gemini CLI', 'gemini-cli': 'Gemini CLI',
  'copilot-cli': 'Copilot CLI', 'copilot-vscode': 'Copilot in VS Code', goose: 'Goose',
  windsurf: 'Windsurf', openclaw: 'OpenClaw', pi: 'Pi', hermes: 'Hermes', kimi: 'Kimi',
  'antigravity-cli': 'Antigravity CLI', kiro: 'Kiro', zcode: 'ZCode', mcode: 'MiniMax Code',
  qwen: 'Qwen Code', omp: 'Oh My Pi', 'pi-mono': 'Pi', transcript: 'Codex',
  'muse-code': 'Muse Code', atomcode: 'AtomCode', dsh: 'DeepSeek Harness', aider: 'Aider',
}));
const dayIndex = (t) => {
  const d = new Date(t);
  return (Date.UTC(2026, d.getMonth(), d.getDate()) - Date.UTC(2026, 0, 1)) / 86400000;
};
export const dayLabel = (i) => new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10);
const nicknames = {
  feature: 'The Builder',
  decision: 'The Architect',
  discovery: 'The Explorer',
  bugfix: 'The Fixer',
  refactor: 'The Refiner',
  change: 'The Iterator',
};
function leader(counts, margin = 0) {
  const ordered = kinds.map((k) => [k, counts[k]]).sort((a, b) => b[1] - a[1]);
  if (ordered[0][1] === ordered[1][1] || ordered[0][1] - ordered[1][1] < margin) return 'tie';
  return ordered[0][0];
}
// A nickname for the records. Small samples, ties and unstable leads get the plain breakdown.
export function nickname({ total, active, sessions, counts, sessionLeads }) {
  if (total < 10 || active < 3 || sessions < 5) return null;
  const top = leader(counts, total * 0.05);
  if (top === 'tie' || top !== leader(sessionLeads, sessions * 0.05) || sessionLeads[top] <= sessionLeads.tie)
    return null;
  return { kind: top, label: nicknames[top] };
}
export class Summary {
  total = 0;
  memoryTags = 0;
  promptTags = 0;
  tagged = 0;
  counts = emptyCounts();
  calendar = Array(365).fill(0);
  dailyCounts = [];
  sessions = new Map();
  first = null;
  decision = null;
  last = null;
  add(record) {
    const { id, ms, sid, turn, kind, memory_agent, prompt_agent } = record;
    const day = dayIndex(ms);
    if (
      !kinds.includes(kind) ||
      ![sid, turn].every(Number.isSafeInteger) ||
      turn < 1 ||
      day < 0 ||
      day >= this.calendar.length
    )
      throw Error('Invalid record');
    this.total++;
    this.counts[kind]++;
    this.calendar[day]++;
    (this.dailyCounts[day] ??= emptyCounts())[kind]++;
    if (memory_agent) this.memoryTags++;
    if (prompt_agent) this.promptTags++;
    if (memory_agent || prompt_agent) this.tagged++;
    let session = this.sessions.get(sid);
    if (!session) {
      session = { counts: emptyCounts(), turns: new Set(), n: 0, tool: tools.get(record.source) };
      this.sessions.set(sid, session);
    }
    session.counts[kind]++;
    session.n++;
    session.turns.add(turn);
    const ref = { id, day, kind };
    if (this.first && kind === 'decision' && !this.decision) this.decision = ref;
    if (!this.first) this.first = ref;
    this.last = ref;
  }
  finish(getTitle) {
    let length = 0,
      best = 0,
      end = -1,
      peak = null,
      turns = 0,
      discoveryDecisionDays = 0;
    const days = [],
      months = {},
      dayLeads = { ...emptyCounts(), tie: 0 },
      sessionLeads = { ...emptyCounts(), tie: 0 };
    for (const [i, count] of this.calendar.entries()) {
      if (!count) {
        length = 0;
        continue;
      }
      const date = dayLabel(i),
        month = date.slice(0, 7);
      if (++length > best) {
        best = length;
        end = i;
      }
      days.push({ date, count });
      dayLeads[leader(this.dailyCounts[i])]++;
      if (this.dailyCounts[i].discovery && this.dailyCounts[i].decision) discoveryDecisionDays++;
      months[month] = (months[month] ?? 0) + count;
      if (!peak || peak.count < count) peak = { date, count };
    }
    const largest = [];
    const byTool = new Map();
    for (const item of this.sessions.values()) {
      if (item.tool) {
        const count = byTool.get(item.tool) ?? { name: item.tool, sessions: 0, memories: 0 };
        count.sessions++;
        count.memories += item.n;
        byTool.set(item.tool, count);
      }
      sessionLeads[leader(item.counts)]++;
      turns += item.turns.size;
      largest.push(item.n);
      largest.sort((a, b) => b - a);
      if (largest.length > 8) largest.pop();
    }
    const streak = best ? { length: best, from: dayLabel(end - best + 1), to: dayLabel(end) } : null;
    const moments = [];
    function pick(item, label) {
      if (!item) return;
      const moment = { day: dayLabel(item.day), kind: item.kind, label };
      if (getTitle) moment.title = getTitle(item.id);
      moments.push(moment);
    }
    pick(this.first, 'First record');
    if (this.decision && this.decision !== this.last) pick(this.decision, 'A decision along the way');
    if (this.last !== this.first) pick(this.last, 'Latest record');
    const view = {
      total: this.total,
      active: days.length,
      sessions: this.sessions.size,
      tools: [...byTool.values()].sort((a, b) => b.sessions - a.sessions || a.name.localeCompare(b.name, 'en')),
      turns,
      tagged: this.tagged,
      memoryTags: this.memoryTags,
      promptTags: this.promptTags,
      counts: this.counts,
      sessionLeads,
      dayLeads,
      discoveryDecisionDays,
      days,
      months,
      first: days[0]?.date ?? null,
      last: days.at(-1)?.date ?? null,
      streak,
      peak,
      moments,
      top8: largest.reduce((a, b) => a + b, 0),
    };
    const sum = (xs) => Object.values(xs).reduce((a, b) => a + b, 0);
    if (
      sum(this.counts) !== this.total ||
      sum(months) !== this.total ||
      sum(dayLeads) !== days.length ||
      sum(sessionLeads) !== this.sessions.size ||
      this.total < turns ||
      turns < this.sessions.size
    )
      throw Error('Totals disagree');
    return { ...view, style: nickname(view) };
  }
}

export function aggregate(records, getTitle, stop) {
  const scope = {
    local: 0,
    unmatched: 0,
    manual: 0,
    imported: 0,
    other: 0,
    unlinked: 0,
    ambiguous: 0,
    recap: 0,
    included: 0,
    temporary: 0,
  };
  const groups = { standard: new Summary(), untagged: new Summary(), all: new Summary(), untaggedAll: new Summary() };
  let previous = null;
  for (const row of records) {
    if (!Number.isSafeInteger(row.id) || !Number.isSafeInteger(row.ms) || previous === row.id)
      throw Error('Ambiguous observation');
    previous = row.id;
    scope.local++;
    scope[row.bucket]++;
    if (row.bucket !== 'included') continue;
    const tagged = row.memory_agent || row.prompt_agent;
    groups.all.add(row);
    if (!tagged) groups.untaggedAll.add(row);
    if (row.temporary) {
      scope.temporary++;
      continue;
    }
    groups.standard.add(row);
    if (!tagged) groups.untagged.add(row);
  }
  const views = Object.fromEntries(Object.entries(groups).map(([key, group]) => [key, group.finish(getTitle)]));
  if (
    scope.local !==
      scope.unmatched +
        scope.manual +
        scope.imported +
        scope.other +
        scope.unlinked +
        scope.ambiguous +
        scope.recap +
        scope.included ||
    scope.included !== views.all.total ||
    views.all.total - views.standard.total !== scope.temporary ||
    views.standard.total - views.standard.tagged !== views.untagged.total ||
    views.all.total - views.all.tagged !== views.untaggedAll.total
  )
    throw Error('Scopes disagree');
  for (const [key, view] of Object.entries(views)) {
    const unt = key === 'all' || key === 'untaggedAll' ? views.untaggedAll : views.untagged;
    view.story = storyOf(view, unt, stop);
  }
  return { scope, views };
}
