/**
 * Sent on every sync hub request, comma-separated.
 *
 * `quarantine-unknown-kinds`: when a pull meets an op whose kind this client
 * does not know, SyncApply sets it aside in sync_pull_quarantine and moves the
 * cursor past it, instead of retrying the same page forever (true since
 * v13.29.0). The hub records it per device and lists `work_state` in
 * `content_kinds` for an account once every active device has said so
 * (claude-mem-pro drizzle, cmem_sync_status).
 *
 * `top-of-mind-lists`: this client keeps the top-of-mind work_state lists
 * (project `__top_of_mind__`) out of to-do lists. Released versions before it
 * pick hidden lists by name only and would show those rows as to-dos, so the
 * hub holds them back from `/v1/sync/changes` unless a request says this
 * (docs: the shared top-of-mind contract). A client that starts saying it has
 * already moved its cursor past rows it was never sent; SyncClient fetches
 * them once with `only=top-of-mind` (TOP_OF_MIND_CATCH_UP_ONLY).
 */
export const SYNC_CAPABILITIES_HEADER = 'X-Sync-Capabilities';
export const QUARANTINE_UNKNOWN_KINDS_CAPABILITY = 'quarantine-unknown-kinds';
export const TOP_OF_MIND_LISTS_CAPABILITY = 'top-of-mind-lists';
export const SYNC_CAPABILITIES = [QUARANTINE_UNKNOWN_KINDS_CAPABILITY, TOP_OF_MIND_LISTS_CAPABILITY].join(',');
/** `GET /v1/sync/changes?only=…`: only the ops the top-of-mind holdback hides. */
export const TOP_OF_MIND_CATCH_UP_ONLY = 'top-of-mind';
/**
 * A hub answering a request WITHOUT `top-of-mind-lists` keeps each held-back
 * op's seq on the page as a stand-in change `{seq, body: "", operation_sha256:
 * "", server_ts, held_back: "top-of-mind"}`. Releases from v17.17.0 refuse a
 * page with a sequence gap, so leaving the op out would stop their pulls; a
 * change they cannot decode is set aside and the cursor moves past it.
 */
export const TOP_OF_MIND_HELD_BACK = 'top-of-mind';
