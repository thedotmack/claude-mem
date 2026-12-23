export const TOP_OF_MIND_PROJECT: '__top_of_mind__';
export const TOP_OF_MIND_ITEMS_LIST: 'top-of-mind:items';
export const TOP_OF_MIND_EVENTS_LIST: 'top-of-mind:events';
export function isTopOfMindList(name: unknown): boolean;
export const TOP_OF_MIND_KINDS: readonly ['rule', 'tool'];
export const TOP_OF_MIND_STATUSES: readonly ['on', 'off'];
export const TOP_OF_MIND_SET_BY: readonly ['owner', 'agent', 'my-rules'];
export const TOP_OF_MIND_EVENTS: readonly ['open', 'repeat', 'correction', 'shown'];
export const TOP_OF_MIND_MARK_EVENTS: readonly ['repeat', 'correction'];
