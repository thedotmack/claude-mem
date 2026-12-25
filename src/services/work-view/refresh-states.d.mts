/** What a My Work refresh run says about itself (refresh-states.mjs, the one definition). */
export const REFRESH_STATES: readonly ['idle', 'running', 'ok', 'failed', 'waiting-for-agent'];
export type RefreshState = (typeof REFRESH_STATES)[number];
