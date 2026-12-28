// Top of mind lives in work_state rows (docs: the shared top-of-mind contract), under one project no checkout
// has, so the rows sync through the existing work_state lane and never show in a real project's lists. Two lists:
// the markers (one row per write, the latest per item_id wins) and the append-only event timeline. Like My Rules
// and My Focus, both are system lists: My Work, the SessionStart section and work_state_write leave them alone.
export const TOP_OF_MIND_PROJECT = '__top_of_mind__';
export const TOP_OF_MIND_ITEMS_LIST = 'top-of-mind:items';
export const TOP_OF_MIND_EVENTS_LIST = 'top-of-mind:events';

/** True for either top-of-mind list, whatever project it is under. */
export const isTopOfMindList = (name) => name === TOP_OF_MIND_ITEMS_LIST || name === TOP_OF_MIND_EVENTS_LIST;

// The one definition of every value a top-of-mind row carries (the shared contract). top-of-mind.ts types them and
// the worker's request checks and the MCP tool schemas take them from here; none of them types the values again.
/**
 * What a marker is: a standing rule, the tool for a job, or a how-to node of the
 * owner's graph (`how`, written only as an observation; readers before it skip it).
 */
export const TOP_OF_MIND_KINDS = ['rule', 'tool', 'how'];
/** `off` takes an item out of top of mind; its observation stays searchable. */
export const TOP_OF_MIND_STATUSES = ['on', 'off'];
/**
 * Who wrote a marker. `layer3` is a how node learned from past work after a miss (top-of-mind/layer3.ts): it reads
 * as "not confirmed" until the owner or an agent marks it again. The mark route refuses it from callers.
 */
export const TOP_OF_MIND_SET_BY = ['owner', 'agent', 'my-rules', 'layer3'];
/** The timeline's events. `miss` is a prompt that asked for a job no how-to node covers; it moves no score. */
export const TOP_OF_MIND_EVENTS = ['open', 'repeat', 'correction', 'shown', 'miss'];
/** The events a mark can add for an item already marked. */
export const TOP_OF_MIND_MARK_EVENTS = ['repeat', 'correction'];

// Version 2 of the contract (docs/architecture/top-of-mind.md): marks, repeats, corrections and misses are written
// as observations of this type under TOP_OF_MIND_PROJECT, with their structure under this metadata key. `shown` and
// `open` stay work_state events. Readers fold both stores.
export const TOP_OF_MIND_OBSERVATION_TYPE = 'top_of_mind';
export const TOP_OF_MIND_METADATA_KEY = 'cmem_tom_v1';
/**
 * What one top-of-mind observation records. Every write is a new observation; none is ever edited. `layer3` is the
 * record of one layer 3 run after a miss (what it found, which runner, which misses); it adds no item and no score.
 */
export const TOP_OF_MIND_OBSERVATION_EVENTS = ['mark', 'repeat', 'correction', 'miss', 'layer3'];
