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
/**
 * `top-of-mind-observations`: this client keeps top-of-mind observations
 * (project `__top_of_mind__`, type `top_of_mind`; docs/architecture/top-of-mind.md)
 * out of search and lists. Clients before it would show them, so the hub holds
 * them back from a pull without it, decided apart from `top-of-mind-lists`
 * (17.20.x says that one and not this). SyncClient fetches what was held back
 * once with `only=top-of-mind-observations`. A hub that does this holdback
 * lists the same value in its status record's `capabilities`, and CloudSync
 * pushes these observations only to such a hub.
 */
export const TOP_OF_MIND_OBSERVATIONS_CAPABILITY = 'top-of-mind-observations';
export const SYNC_CAPABILITIES = [
  QUARANTINE_UNKNOWN_KINDS_CAPABILITY, TOP_OF_MIND_LISTS_CAPABILITY, TOP_OF_MIND_OBSERVATIONS_CAPABILITY,
].join(',');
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
/** `GET /v1/sync/changes?only=…`: only the top-of-mind observations the holdback hides. */
export const TOP_OF_MIND_OBSERVATIONS_CATCH_UP_ONLY = 'top-of-mind-observations';
/** The stand-in value for a held-back top-of-mind observation; kept apart from TOP_OF_MIND_HELD_BACK. */
export const TOP_OF_MIND_OBSERVATIONS_HELD_BACK = 'top-of-mind-observations';
/**
 * sync_state key CloudSync writes from the hub's status record: '1' while the
 * hub lists `top-of-mind-observations` in `capabilities`. Until then every
 * upload reader keeps `__top_of_mind__` observations in the local outbox
 * (topOfMindObservationPushGateSql).
 */
export const HUB_HOLDS_BACK_TOP_OF_MIND_OBSERVATIONS_KEY = 'hub_holds_back_top_of_mind_observations';

/**
 * The push gate, as one SQL clause on an observation row: not a top-of-mind
 * observation, or the hub holds those back from older clients. Read at query
 * time, so a hub that starts or stops saying so takes effect on the next read.
 */
export function topOfMindObservationPushGateSql(projectSql: string): string {
  return `(${projectSql} IS NOT '__top_of_mind__' OR EXISTS (
    SELECT 1 FROM sync_state AS hub_cap WHERE hub_cap.k = '${HUB_HOLDS_BACK_TOP_OF_MIND_OBSERVATIONS_KEY}' AND hub_cap.v = '1'
  ))`;
}
