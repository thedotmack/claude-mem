/**
 * True for a key this ledger uses for one conversation: the JSON array
 * `["conversation", platformSource, contentSessionId]` request-projection.mjs
 * writes. A key in another shape (an older format, a hand edit, a member from
 * another device) names no conversation, so a reader skips it instead of
 * parsing it.
 */
export function isConversationKey(value: string): boolean;
