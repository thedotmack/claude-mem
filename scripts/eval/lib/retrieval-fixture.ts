import type { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import cases from '../fixtures/retrieval/cases.json' with { type: 'json' };
import memories from '../fixtures/retrieval/memories.json' with { type: 'json' };
import topOfMind from '../fixtures/retrieval/top-of-mind.json' with { type: 'json' };
import { openEvalContext, type EvalContext } from './arm.js';

export type ProjectName = keyof typeof memories.projects;
type RowKind = 'observation' | 'summary' | 'prompt';

interface Memory {
  key: string;
  project?: ProjectName;
  /** Days before the run and the time in UTC, "-24 09:15". */
  at: string;
}

export const MEMORIES = memories as unknown as {
  projects: Record<ProjectName, string>;
  observations: Array<Memory & {
    type: string; title: string; subtitle: string; narrative: string; facts: string[]; read?: string[]; changed?: string[];
  }>;
  summaries: Array<Memory & { request: string; investigated: string; learned: string; completed: string; next_steps: string }>;
  prompts: Array<Memory & { text: string }>;
};

export const SEARCH_GROUPS = ['exact', 'paraphrase', 'newest-wins', 'nothing-there'] as const;

export interface SearchCase {
  key: string;
  group: typeof SEARCH_GROUPS[number];
  project?: ProjectName;
  query: string;
  /** The memories that answer the query; empty when none does. */
  right: string[];
  /** For newest-wins: the versions that the right one replaced. */
  old?: string[];
}

export interface TimelineCase {
  key: string;
  project?: ProjectName;
  /** Either the words to look up, or `at`: a memory's key, or a time like "-19 09:05". */
  query?: string;
  at?: string;
  depth?: number;
  /** The memory the timeline should be centred on. A time has none: the labels on both sides say where it falls. */
  anchor?: string;
  /** What led up to it and what followed, oldest first. */
  before: string[];
  after: string[];
}

export interface TopOfMindItemCase {
  key: string;
  kind: 'rule' | 'tool';
  text: string;
  /** The words at the first mark, when they were changed later. */
  was?: string;
  steps?: string;
  /** Why it should no longer be on the list. Items without it are listed in the order they should be ranked. */
  gone?: string;
  /** What happened, oldest first: "<days ago> mark|repeat|open|correction|shown|off|on". */
  history: string[];
}

export interface TopOfMindPromptCase {
  key: string;
  text: string;
  /** The items that apply; empty when showing nothing is right. */
  fits: string[];
  /** Items that are fine to show too, and not a miss when left out. */
  also?: string[];
}

export const SEARCH_CASES = cases.search as SearchCase[];
export const TIMELINE_CASES = cases.timeline as TimelineCase[];
export const TOP_OF_MIND_ITEMS = topOfMind.items as TopOfMindItemCase[];
export const TOP_OF_MIND_PROMPTS = topOfMind.prompts as TopOfMindPromptCase[];

const DAY_MS = 86_400_000;

/** Ages are counted from the last UTC midnight, so every run sees the same ages and the same days, also when it runs past midnight. */
const TODAY = Math.floor(Date.now() / DAY_MS) * DAY_MS;

export function epochOf(at: string): number {
  const match = /^-(\d+) (\d\d):(\d\d)$/.exec(at);
  if (!match) throw new Error(`Not a fixture time: ${at}`);
  return TODAY - Number(match[1]) * DAY_MS + (Number(match[2]) * 60 + Number(match[3])) * 60_000;
}

export interface FixtureRow { key: string; kind: RowKind; project: ProjectName; id: number; epoch: number }

export interface RetrievalFixture {
  context: EvalContext;
  store: SessionStore;
  byKey: ReadonlyMap<string, FixtureRow>;
  /** The row behind an id as the agent sees it: "12", "S3" (summary) or "P4" (prompt). */
  byRef: ReadonlyMap<string, FixtureRow>;
}

const REF_PREFIX: Record<RowKind, string> = { observation: '', summary: 'S', prompt: 'P' };
export const refOf = (row: FixtureRow): string => `${REF_PREFIX[row.kind]}${row.id}`;

export function openRetrievalFixture(cacheDir: string, dbPath?: string): RetrievalFixture {
  const projectOf = (row: Memory) => row.project ?? 'main';
  const context = openEvalContext({
    docs: MEMORIES.observations.map(row => ({
      key: row.key, project: MEMORIES.projects[projectOf(row)], type: row.type, title: row.title, subtitle: row.subtitle,
      narrative: row.narrative, facts: row.facts, filesRead: row.read, filesModified: row.changed, createdAt: epochOf(row.at),
    })),
    queries: [],
  }, cacheDir, dbPath);
  const { store } = context;
  const byKey = new Map<string, FixtureRow>();
  const byRef = new Map<string, FixtureRow>();
  const add = (row: Memory, kind: RowKind, id: number) => {
    if (byKey.has(row.key)) throw new Error(`Duplicate memory key: ${row.key}`);
    const entry: FixtureRow = { key: row.key, kind, project: projectOf(row), id, epoch: epochOf(row.at) };
    byKey.set(row.key, entry);
    byRef.set(refOf(entry), entry);
  };
  try {
    for (const row of MEMORIES.observations) add(row, 'observation', context.idByKey.get(row.key)!);
    for (const { key, at, project, ...summary } of MEMORIES.summaries) {
      const name = MEMORIES.projects[project ?? 'main'];
      add({ key, at, project }, 'summary', store.storeSummary(`memory-${name}`, name, { ...summary, notes: null }, 1, 0, epochOf(at)).id);
    }
    // The timeline names a prompt by its number, so the number is the row's place in the file, which is also its id.
    MEMORIES.prompts.forEach((row, index) => {
      const id = store.saveUserPrompt(`content-${MEMORIES.projects[projectOf(row)]}`, index + 1, row.text, undefined, undefined, undefined, epochOf(row.at));
      if (id !== index + 1) throw new Error(`Prompt ${row.key} got id ${id}, expected ${index + 1}`);
      add(row, 'prompt', id);
    });
    return { context, store, byKey, byRef };
  } catch (error) {
    store.close();
    throw error;
  }
}
