// What a My Work refresh run says about itself. This is the one definition: the worker's status type
// (auto-refresh-worker.d.mts), the shared record check (shared-projection.mjs) and My Work's wire type
// (work-view-api-types.ts WorkViewRefreshState) all take it from here. No imports, so every bundle can load it.
// Its one writer is AutoRefreshWorker (auto-refresh-worker.mjs).
export const REFRESH_STATES = ['idle', 'running', 'ok', 'failed', 'waiting-for-agent'];
