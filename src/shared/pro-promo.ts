/** Landing page for the trial. */
export const PRO_TRIAL_URL = 'https://cmem.ai/cloud-sync';

export type ProPromoSource =
  | 'installer'
  | 'session-start'
  | 'context-banner'
  | 'welcome-hint'
  | 'viewer'
  | 'status-bar';

/**
 * The standard free trial cmem.ai grants, in days. The server assigns the
 * duration at claim time; promo links carry only source attribution.
 */
export const PRO_TRIAL_MAX_DAYS = 30;

/** Public offer label shared by the installer and promotional surfaces. */
export const PRO_TRIAL_LABEL = `Try Cloud Sync free for ${PRO_TRIAL_MAX_DAYS} days`;

/** Trial landing URL tagged with the surface the user clicked from. */
export function proTrialUrl(source: ProPromoSource): string {
  return `${PRO_TRIAL_URL}?from=${source}`;
}

export const PRO_TRIAL_PITCH = `${PRO_TRIAL_LABEL}. No card required. $12/month if you choose to continue.`;

/**
 * One-line pitch + link, for plain-text surfaces (hook banners, welcome hint).
 * Callers that want ANSI styling should compose from PRO_TRIAL_PITCH and
 * proTrialUrl() instead so the escape codes stay at the presentation layer.
 *
 * `plan` is CLAUDE_MEM_PRO_PLAN. The pitch is left out once the install has a
 * plan (trial, pro, Cloud Sync or a TeamBrain seat) and kept for installs with no plan
 * (empty or `none`), as decided on #5540.
 */
export function proTrialLine(source: ProPromoSource, plan = ''): string {
  const trimmedPlan = plan.trim();
  if (trimmedPlan === 'trial' || trimmedPlan === 'pro' || trimmedPlan === 'cloud_sync' || trimmedPlan === 'teambrain_seat') return '';
  return `${String.fromCodePoint(0x2728)} ${PRO_TRIAL_PITCH} ${proTrialUrl(source)}`;
}
