/**
 * Cloud Sync trial promo for the viewer header.
 *
 * Mirrors `src/shared/pro-promo.ts` — the viewer's tsconfig pins rootDir to
 * this directory, so it cannot import the Node-side module. Change both
 * together when the offer or the URL moves.
 */

/**
 * The standard free trial cmem.ai grants, in days.
 */
export const PRO_TRIAL_MAX_DAYS = 30;

/** Public offer label, mirrored from the Node-side shared module. */
export const PRO_TRIAL_LABEL = `Try Cloud Sync free for ${PRO_TRIAL_MAX_DAYS} days`;

/** Trial landing URL, tagged so cmem.ai can attribute viewer-sourced signups. */
export const PRO_TRIAL_URL = 'https://cmem.ai/cloud-sync?from=viewer';

export const PRO_TRIAL_PITCH = `${PRO_TRIAL_LABEL}. No card required. $12/month if you choose to continue.`;

/** Header CTA label. The full pitch rides in the title/aria attributes. */
export const PRO_TRIAL_SHORT = PRO_TRIAL_LABEL;

/**
 * TeamBrain discovery link, shown until this install joins a team. Mirrors
 * teamBrainStartUrl() in `src/shared/teambrain.ts` for the hosted origin.
 */
export const TEAMBRAIN_START_URL = 'https://cmem.ai/teambrain/start';
export const TEAMBRAIN_PITCH = 'TeamBrain: see who on your team is working on what, inside every session';
