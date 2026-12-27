/**
 * Landing page for the trial. Shown as a plain link: the owner's rule (Dec 19, 2026)
 * is that links people see carry no tracking tags such as `?from=` or `utm_`.
 */
export const PRO_TRIAL_URL = 'https://cmem.ai/cloud-sync';

/**
 * The standard free trial cmem.ai grants, in days. The server assigns the
 * duration at claim time; promo links carry only source attribution.
 */
export const PRO_TRIAL_MAX_DAYS = 30;

/** Public offer label shared by the installer and promotional surfaces. */
export const PRO_TRIAL_LABEL = `Try Cloud Sync free for ${PRO_TRIAL_MAX_DAYS} days`;

export const PRO_TRIAL_PITCH = `${PRO_TRIAL_LABEL}. No card required. $12/month if you choose to continue.`;

/**
 * One-line pitch + link, for plain-text surfaces (hook banners, welcome hint).
 * Callers that want ANSI styling should compose from PRO_TRIAL_PITCH and
 * PRO_TRIAL_URL instead so the escape codes stay at the presentation layer.
 *
 * `plan` is CLAUDE_MEM_PRO_PLAN. The pitch is left out once the install has a
 * plan (trial, pro, Cloud Sync or a TeamBrain seat) and kept for installs with no plan
 * (empty or `none`), as decided on #5540.
 */
export function proTrialLine(plan = ''): string {
  const trimmedPlan = plan.trim();
  if (trimmedPlan === 'trial' || trimmedPlan === 'pro' || trimmedPlan === 'cloud_sync' || trimmedPlan === 'teambrain_seat') return '';
  return `${String.fromCodePoint(0x2728)} ${PRO_TRIAL_PITCH} ${PRO_TRIAL_URL}`;
}
