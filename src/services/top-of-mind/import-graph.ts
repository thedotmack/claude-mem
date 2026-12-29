// SPDX-License-Identifier: Apache-2.0
/**
 * Import a how-to graph file into top of mind: one top_of_mind observation per
 * node or rule that is missing or changed, nothing for one that is the same.
 * Running it twice writes nothing the second time; `off` turns off what the
 * graph added, and importing again turns it back on. Nothing runs this by
 * itself: only `npx claude-mem top-of-mind import <path>` on the person's own
 * machine, through POST /api/top-of-mind/import. The file is data; the worker
 * never opens a path.
 */
import { createHash } from 'node:crypto';
import { stripMemoryTags } from '../../utils/tag-stripping.js';
import {
  TOP_OF_MIND_NARRATIVE_MAX_CHARS, isObservationDocId, isTopOfMindNodeKey, markTopOfMind, readTopOfMindItems,
  sameTopOfMindState, topOfMindHowItemId, topOfMindItemId, topOfMindKeyedItemId, topOfMindLine,
  type TopOfMindItem, type TopOfMindStore,
} from './top-of-mind.js';

export interface TopOfMindGraphNode {
  key: string;
  title?: string | null;
  parent?: string | null;
  text?: string | null;
  narrative?: string | null;
  links?: string[];
  sources?: string[];
}

export interface TopOfMindGraphRule {
  key: string;
  node?: string | null;
  text: string;
  /** A rule may name the observation it marks; a hand-marked rule on it is then reused. */
  target?: string | null;
  sources?: string[];
}

export interface TopOfMindGraph {
  graph: string;
  version: number;
  nodes: TopOfMindGraphNode[];
  rules: TopOfMindGraphRule[];
}

export interface TopOfMindImportCounts {
  added: number;
  updated: number;
  unchanged: number;
  turnedOff: number;
}

const MAX_ENTRIES = 500;
const MAX_TEXT_CHARS = 2_000;

type Check = { ok: true; graph: TopOfMindGraph } | { ok: false; error: string };

const optionalString = (value: unknown, max: number): boolean =>
  value === undefined || value === null || (typeof value === 'string' && value.length <= max);

const keyList = (value: unknown, valid: (entry: unknown) => boolean): boolean =>
  value === undefined || value === null || (Array.isArray(value) && value.length <= 20 && value.every(valid));

/**
 * The graph file's shape, checked before anything is written: a name, a
 * version, and nodes and rules whose keys, texts and links are the right type
 * and length. Extra fields (sources of the export, `said_by`, counts) are kept
 * in the file and ignored here.
 */
export function validateTopOfMindGraph(input: unknown): Check {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'The graph must be a JSON object.' };
  const raw = input as Record<string, unknown>;
  if (typeof raw.graph !== 'string' || !raw.graph.trim() || raw.graph.length > 100) return { ok: false, error: 'graph must name the graph (at most 100 characters).' };
  if (typeof raw.version !== 'number' || !Number.isSafeInteger(raw.version) || raw.version < 1) return { ok: false, error: 'version must be a whole number, 1 or more.' };
  const nodes = raw.nodes ?? [];
  const rules = raw.rules ?? [];
  if (!Array.isArray(nodes) || !Array.isArray(rules)) return { ok: false, error: 'nodes and rules must be lists.' };
  if (nodes.length + rules.length > MAX_ENTRIES) return { ok: false, error: `A graph holds at most ${MAX_ENTRIES} nodes and rules.` };
  const keys = new Set<string>();
  for (const [index, node] of nodes.entries()) {
    const entry = node as Record<string, unknown> | null;
    const where = `nodes[${index}]`;
    if (!entry || typeof entry !== 'object' || !isTopOfMindNodeKey(entry.key)) return { ok: false, error: `${where}.key must be a node key.` };
    if (keys.has(entry.key)) return { ok: false, error: `${where}.key ${entry.key} appears twice.` };
    keys.add(entry.key);
    if (!optionalString(entry.title, 200) || !optionalString(entry.text, MAX_TEXT_CHARS) || !optionalString(entry.narrative, TOP_OF_MIND_NARRATIVE_MAX_CHARS)) {
      return { ok: false, error: `${where} has a title, text or narrative that is not text of the allowed length.` };
    }
    if (entry.parent !== undefined && entry.parent !== null && !isTopOfMindNodeKey(entry.parent)) return { ok: false, error: `${where}.parent must be a node key.` };
    if (!keyList(entry.links, isTopOfMindNodeKey) || !keyList(entry.sources, isObservationDocId)) {
      return { ok: false, error: `${where}.links must be node keys and sources observation:<43> ids, at most 20 each.` };
    }
    if (!(typeof entry.text === 'string' && entry.text.trim()) && !(typeof entry.title === 'string' && entry.title.trim())) {
      return { ok: false, error: `${where} needs a text or a title.` };
    }
  }
  for (const [index, rule] of rules.entries()) {
    const entry = rule as Record<string, unknown> | null;
    const where = `rules[${index}]`;
    if (!entry || typeof entry !== 'object' || !isTopOfMindNodeKey(entry.key)) return { ok: false, error: `${where}.key must be a key like rule/some-words.` };
    if (keys.has(entry.key)) return { ok: false, error: `${where}.key ${entry.key} appears twice.` };
    keys.add(entry.key);
    if (typeof entry.text !== 'string' || !entry.text.trim() || entry.text.length > MAX_TEXT_CHARS) return { ok: false, error: `${where}.text must be one line of text.` };
    if (entry.node !== undefined && entry.node !== null && !isTopOfMindNodeKey(entry.node)) return { ok: false, error: `${where}.node must be a node key.` };
    if (entry.target !== undefined && entry.target !== null && !isObservationDocId(entry.target)) return { ok: false, error: `${where}.target must be an observation:<43> id.` };
    if (!keyList(entry.sources, isObservationDocId)) return { ok: false, error: `${where}.sources must be observation:<43> ids, at most 20.` };
  }
  // A file whose parents loop would write the nodes before the loop and refuse the one that
  // closes it, so a loop refuses the whole file and nothing is written.
  const parentOf = new Map((nodes as TopOfMindGraphNode[]).map(node => [node.key, node.parent ?? null]));
  for (const key of parentOf.keys()) {
    const seen = new Set<string>();
    for (let at: string | null = key; at; at = parentOf.get(at) ?? null) {
      if (seen.has(at)) return { ok: false, error: `The parents of ${key} loop back on themselves.` };
      seen.add(at);
    }
  }
  return { ok: true, graph: { graph: raw.graph.trim(), version: raw.version, nodes: nodes as TopOfMindGraphNode[], rules: rules as TopOfMindGraphRule[] } };
}

const entryHash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32);

/** Parents first, so a child's cycle check sees the node above it. */
function parentsFirst(nodes: readonly TopOfMindGraphNode[]): TopOfMindGraphNode[] {
  const byKey = new Map(nodes.map(node => [node.key, node]));
  const ordered: TopOfMindGraphNode[] = [];
  const placed = new Set<string>();
  const visit = (node: TopOfMindGraphNode, path: Set<string>): void => {
    if (placed.has(node.key) || path.has(node.key)) return;
    const parent = node.parent ? byKey.get(node.parent) : undefined;
    if (parent) visit(parent, new Set(path).add(node.key));
    placed.add(node.key);
    ordered.push(node);
  };
  for (const node of nodes) visit(node, new Set());
  return ordered;
}

/**
 * Import the graph. Each entry writes a mark observation only when the item
 * is missing, or its text, structure, status or import hash differs from the
 * file. A rule that names a target reuses an item already marked by hand on
 * it. With `off`, every item this graph added is turned off; nothing is
 * deleted. Returns what changed.
 */
export function importTopOfMindGraph(
  store: TopOfMindStore,
  graph: TopOfMindGraph,
  options: { off?: boolean; nowEpoch?: number } = {},
): TopOfMindImportCounts {
  const counts: TopOfMindImportCounts = { added: 0, updated: 0, unchanged: 0, turnedOff: 0 };
  const now = options.nowEpoch ?? Date.now();
  const deviceId = store.getLocalSyncDeviceId();
  const current = () => new Map(readTopOfMindItems(store.db, deviceId).map(item => [item.itemId, item]));

  if (options.off) {
    for (const item of current().values()) {
      if (item.importStamp?.graph !== graph.graph || item.status === 'off') continue;
      const result = markTopOfMind(store, {
        kind: item.kind, node: item.node, key: item.kind === 'how' ? null : item.key, observation: item.key ? null : item.observation,
        text: item.text, status: 'off', event: 'mark', setBy: 'owner',
      }, now);
      if (result.ok) counts.turnedOff++;
    }
    return counts;
  }

  const stamp = (hash: string) => ({ graph: graph.graph, version: graph.version, hash });
  const record = (existing: TopOfMindItem | undefined, changed: boolean) => {
    if (!existing) counts.added++;
    else if (changed) counts.updated++;
    else counts.unchanged++;
  };

  for (const node of parentsFirst(graph.nodes)) {
    // Saved, synced and put in later questions, so private text and secrets come out
    // before the cuts and the hash. A redaction marker can be longer than what it
    // replaces, so the narrative is cut here as the store would cut it.
    // A title that was all private becomes the key: with none, the mark would keep an older title, private words and all.
    const title = stripMemoryTags(node.title ?? '').slice(0, 120).trimEnd() || (node.title?.trim() ? node.key : null);
    const text = topOfMindLine(stripMemoryTags(node.text ?? '') || title || node.key).trimEnd();
    const next = {
      text, status: 'on' as const, title, node: node.key, parent: node.parent ?? null,
      links: node.links ?? [], sources: node.sources ?? [], narrative: stripMemoryTags(node.narrative ?? '').slice(0, TOP_OF_MIND_NARRATIVE_MAX_CHARS).trim() || null, observation: null,
    };
    const hash = entryHash(['how', next]);
    const existing = current().get(topOfMindHowItemId(node.key));
    if (existing && sameTopOfMindState(existing, { ...next, skill: existing.skill, importHash: hash })) {
      record(existing, false);
      continue;
    }
    const result = markTopOfMind(store, {
      kind: 'how', node: node.key, parent: next.parent, title, text, narrative: next.narrative,
      links: next.links, sources: next.sources, setBy: 'owner', event: 'mark', importStamp: stamp(hash),
    }, now);
    if (result.ok) record(existing, true);
  }

  for (const rule of graph.rules) {
    const text = topOfMindLine(stripMemoryTags(rule.text)).trimEnd();
    const target = rule.target ?? null;
    // A hand-marked rule on the same target is this rule: write to it rather than a second item.
    const items = current();
    const handMarked = target ? items.get(topOfMindItemId('rule', target)) : undefined;
    const itemId = handMarked ? handMarked.itemId : topOfMindKeyedItemId('rule', rule.key);
    const existing = handMarked ?? items.get(itemId);
    const next = {
      text, status: 'on' as const, title: existing?.title ?? null, node: rule.node ?? null, parent: null,
      links: [] as string[], sources: rule.sources ?? [], narrative: existing?.narrative ?? null, observation: target ?? existing?.observation ?? null,
    };
    const hash = entryHash(['rule', rule.key, next.text, next.node, next.sources, target]);
    if (existing && sameTopOfMindState(existing, { ...next, skill: existing.skill, importHash: hash })) {
      record(existing, false);
      continue;
    }
    const result = markTopOfMind(store, {
      kind: 'rule', ...(handMarked ? { observation: target } : { key: rule.key, observation: target }),
      node: next.node, text, sources: next.sources, setBy: 'owner', event: 'mark', importStamp: stamp(hash),
    }, now);
    if (result.ok) record(existing, true);
  }
  return counts;
}
