// SPDX-License-Identifier: Apache-2.0
/**
 * me.md in Claude-Mem's top of mind: putting it in, keeping it current while
 * it's in, taking it out, and counting what the owner uses. Everything goes
 * through top of mind's own functions; nothing here writes a record itself.
 */
import { shortDate, type Menu } from '../../../plugin/ui/personal-ai/core.mjs';
import { importTopOfMindGraph, validateTopOfMindGraph, type TopOfMindGraph } from '../top-of-mind/import-graph.js';
import {
  appendTopOfMindEventsWithoutWaiting, markTopOfMind, rankTopOfMindHowNodes, readTopOfMindForRanking, readTopOfMindItems,
  topOfMindHowItemId, type TopOfMindItem, type TopOfMindStore,
} from '../top-of-mind/top-of-mind.js';
import { isStarted, readText, writeText } from './folder.js';
import { buildTopOfMindGraph, ENTRY_NODE_PREFIX, orderMe, PERSONAL_AI_GRAPH } from './top-of-mind-graph.js';

/** Where these events say they come from. */
const SOURCE_PROJECT = 'personal-ai';
/** More than any score: an entry pinned in top of mind itself goes before the rest in me.md too. */
const PINNED_FIRST = 1e9;
const NOTHING: TopOfMindGraph = { graph: PERSONAL_AI_GRAPH, version: 1, nodes: [], rules: [] };

export interface SyncResult {
  /** Entries in top of mind now. */
  entries: number;
  /** Ids that stayed out: a part answered never, an id used twice, or no room. */
  leftOut: string[];
  /** Records written or turned off. */
  changed: number;
}

export interface TopOfMindLinkDependencies {
  store: () => TopOfMindStore;
  /** Called after records were written, so Cloud Sync and the corpus catch up. */
  written: () => void;
  menu: () => Menu;
}

export function createTopOfMindLink({ store: openStore, written, menu }: TopOfMindLinkDependencies) {
  const ours = (store: TopOfMindStore): TopOfMindItem[] => readTopOfMindItems(store.db, store.getLocalSyncDeviceId())
    .filter(item => item.importStamp?.graph === PERSONAL_AI_GRAPH && item.status !== 'off');
  const nodeOf = (id: string): string => ENTRY_NODE_PREFIX + id;
  const itemOf = (store: TopOfMindStore, id: string): TopOfMindItem | undefined => {
    const itemId = topOfMindHowItemId(nodeOf(id));
    return ours(store).find(item => item.itemId === itemId);
  };

  /** Makes top of mind say what me.md says. */
  function bring(store: TopOfMindStore, dir: string): SyncResult {
    const { graph, leftOut } = buildTopOfMindGraph(readText(dir, 'me').text, { choices: readText(dir, 'choices').text, menu: menu() });
    // Top of mind already counts the day an entry went in and every use since. A line in me.md with the same day would count one twice.
    const { items, events } = readTopOfMindForRanking(store.db, store.getLocalSyncDeviceId());
    const counted = new Map<string, Set<string>>();
    const count = (itemId: string, atEpoch: number) => counted.set(itemId, (counted.get(itemId) ?? new Set()).add(shortDate(new Date(atEpoch))));
    for (const item of items) count(item.itemId, item.firstMarkedAtEpoch);
    for (const event of events) if (event.event === 'repeat' || event.event === 'open') count(event.itemId, event.atEpoch);
    const today = shortDate();
    for (const node of graph.nodes) {
      const days = counted.get(topOfMindHowItemId(node.key)) ?? new Set([today]);
      node.dates = node.dates?.filter(date => !days.has(date));
    }
    const checked = validateTopOfMindGraph(graph);
    if (!checked.ok) throw new Error(`me.md didn't make a graph top of mind takes: ${checked.error}`);
    const counts = importTopOfMindGraph(store, checked.graph);
    let changed = counts.added + counts.updated;
    // What isn't in me.md any more, or was locked since, goes out.
    const kept = new Set(graph.nodes.map(node => node.key));
    for (const item of ours(store)) {
      if (item.node && kept.has(item.node)) continue;
      const result = markTopOfMind(store, { kind: 'how', node: item.node, text: item.text, status: 'off', event: 'mark', setBy: 'owner' });
      if (result.ok) changed++;
    }
    if (changed > 0) written();
    return { entries: graph.nodes.filter(node => node.parent).length, leftOut, changed };
  }

  return {
    /** Did the owner put me.md in top of mind? */
    isOn: (): boolean => ours(openStore()).length > 0,

    /** Puts me.md in, or brings it up to date, and then puts me.md itself in top of mind's order. */
    sync(dir: string): SyncResult {
      const store = openStore(), result = bring(store, dir);
      const { items, events } = readTopOfMindForRanking(store.db, store.getLocalSyncDeviceId());
      const scores = new Map(rankTopOfMindHowNodes(items, events, Date.now())
        .flatMap(item => item.node?.startsWith(ENTRY_NODE_PREFIX) ? [[item.node.slice(ENTRY_NODE_PREFIX.length), item.score + (item.pinned ? PINNED_FIRST : 0)] as const] : []));
      const me = readText(dir, 'me');
      const text = orderMe(me.text, scores, { choices: readText(dir, 'choices').text, menu: menu() });
      if (text !== me.text) writeText(dir, 'me', { text, rev: me.rev });
      return result;
    },

    /** After a change to the files. Does nothing unless the owner put me.md in. */
    refresh(dir: string): void {
      const store = openStore();
      if (isStarted(dir) && ours(store).length > 0) bring(store, dir);
    },

    /** Takes all of it out. The records stay, turned off. */
    off(): number {
      const { turnedOff } = importTopOfMindGraph(openStore(), NOTHING, { off: true });
      if (turnedOff > 0) written();
      return turnedOff;
    },

    /** The owner opened an entry on the page. */
    opened(id: string): void {
      const store = openStore();
      if (itemOf(store, id)) appendTopOfMindEventsWithoutWaiting(store, [{ itemId: topOfMindHowItemId(nodeOf(id)), event: 'open', context: { sourceProject: SOURCE_PROJECT } }]);
    },

    /** The owner said something about an entry, so it came up again. */
    said(id: string): void {
      const store = openStore(), item = itemOf(store, id);
      if (item && markTopOfMind(store, { kind: 'how', node: item.node, text: item.text, event: 'repeat', setBy: 'owner' }).ok) written();
    },
  };
}
export type TopOfMindLink = ReturnType<typeof createTopOfMindLink>;
