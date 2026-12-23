// Top of mind lives in work_state rows (docs: the shared top-of-mind contract), under one project no checkout
// has, so the rows sync through the existing work_state lane and never show in a real project's lists. Two lists:
// the markers (one row per write, the latest per item_id wins) and the append-only event timeline. Like My Rules
// and My Focus, both are system lists: My Work, the SessionStart section and work_state_write leave them alone.
export const TOP_OF_MIND_PROJECT = '__top_of_mind__';
export const TOP_OF_MIND_ITEMS_LIST = 'top-of-mind:items';
export const TOP_OF_MIND_EVENTS_LIST = 'top-of-mind:events';

/** True for either top-of-mind list, whatever project it is under. */
export const isTopOfMindList = (name) => name === TOP_OF_MIND_ITEMS_LIST || name === TOP_OF_MIND_EVENTS_LIST;
