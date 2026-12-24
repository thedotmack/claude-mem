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
/** What a marker points at: a standing rule, or the tool for a job. */
export const TOP_OF_MIND_KINDS = ['rule', 'tool'];
/** `off` takes an item out of top of mind; its observation stays searchable. */
export const TOP_OF_MIND_STATUSES = ['on', 'off'];
/** Who wrote a marker. */
export const TOP_OF_MIND_SET_BY = ['owner', 'agent', 'my-rules'];
/** The timeline's events. */
export const TOP_OF_MIND_EVENTS = ['open', 'repeat', 'correction', 'shown'];
/** The events a mark can add for an item already marked. */
export const TOP_OF_MIND_MARK_EVENTS = ['repeat', 'correction'];
