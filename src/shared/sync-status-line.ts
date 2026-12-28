/**
 * The "Cloud Sync" line at the top of the SessionStart banner, every session.
 *
 * Two sources, both read by the worker:
 * - this computer's own sync state (viewer-sync-status.ts): on, catching up,
 *   can't reach the cloud, paused; how many records wait to upload;
 * - the account answer from cmem.ai (GET /api/cloud-sync/status, read with
 *   the sync token by CloudSyncAccountStatusReader): trial or paid, days left,
 *   whether a card is saved, memories in the cloud, computers syncing.
 *
 * A Cloud Sync trial install records only CLAUDE_MEM_PRO_PLAN=cloud_sync, so
 * the account answer is the only way the line tells a trialer from a paying
 * user. Pure and display-only: nothing is enabled or disabled by it.
 */

import { PRO_TRIAL_MAX_DAYS } from './pro-promo.js';
import type { ViewerSyncStatus } from './viewer-sync-status.js';

/** Where a synced account connects its other agents (cmem.ai's "Connect your agents" page). */
export const CONNECT_AGENTS_URL = 'https://cmem.ai/connect';

/**
 * A free install's invitation. Links people see carry no tracking tags (owner rule, Dec 19 2026):
 * tagged links read as ads. cmem.ai redirects this plain path and records the status bar there.
 */
export const TRY_SYNC_URL = 'https://cmem.ai/try-sync';

/**
 * The account plans cmem.ai reports (claude-mem-pro src/lib/cloud-sync/status-bar.ts, version 1):
 * a Cloud Sync trial, a paid Cloud Sync plan, sync included with Pro or a TeamBrain seat, or stopped.
 */
export const CLOUD_SYNC_ACCOUNT_PLANS = ['trial', 'paid', 'included', 'stopped'] as const;
export type CloudSyncAccountPlan = (typeof CLOUD_SYNC_ACCOUNT_PLANS)[number];

/** cmem.ai's account answer (claude-mem-pro src/lib/cloud-sync/status-bar.ts, version 1). */
export interface CloudSyncAccountStatus {
  version: 1;
  plan: CloudSyncAccountPlan;
  trial: { endsAt: string; cardSaved: boolean; addCardUrl: string | null } | null;
  memories: number | null;
  devices: number | null;
  lastSyncAt: string | null;
  actionUrl: string | null;
}

/** What the worker's GET /api/sync/bar answers. */
export interface SyncBarState {
  /** `stuck` counts records held back in either direction (push and pull quarantine). */
  local: { configured: boolean; state: ViewerSyncStatus['state']; pending: number; stuck: number; lastSyncAt: number | null } | null;
  account: CloudSyncAccountStatus | null;
}

const DAY_MS = 86_400_000;

/** Only a plain https cmem.ai link (no query string or fragment, so no tags or codes) may reach the banner. */
function cmemLink(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 1_000) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'cmem.ai' && !url.search && !url.hash && !/[\s?#]/.test(value) ? value : null;
  } catch {
    return null;
  }
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** Validate cmem.ai's answer; anything malformed reads as no answer. */
export function parseCloudSyncAccountStatus(input: unknown): CloudSyncAccountStatus | null {
  if (!input || typeof input !== 'object') return null;
  const data = input as Record<string, unknown>;
  const plan = CLOUD_SYNC_ACCOUNT_PLANS.find(candidate => candidate === data.plan);
  if (data.version !== 1 || !plan) return null;
  let trial: CloudSyncAccountStatus['trial'] = null;
  if (plan === 'trial') {
    const raw = data.trial as Record<string, unknown> | null | undefined;
    if (!raw || typeof raw.endsAt !== 'string' || !Number.isFinite(Date.parse(raw.endsAt))) return null;
    trial = { endsAt: raw.endsAt, cardSaved: raw.cardSaved === true, addCardUrl: cmemLink(raw.addCardUrl) };
  }
  const lastSyncAt = typeof data.lastSyncAt === 'string' && Number.isFinite(Date.parse(data.lastSyncAt)) ? data.lastSyncAt : null;
  return {
    version: 1, plan, trial,
    memories: count(data.memories), devices: count(data.devices), lastSyncAt, actionUrl: cmemLink(data.actionUrl),
  };
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
}

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function syncedAgo(at: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

/** "9 days left", "1 day left", "ends today". */
export function trialDaysLeft(endsAt: string, now: number): string {
  const days = Math.ceil((Date.parse(endsAt) - now) / DAY_MS);
  if (days <= 1) return Date.parse(endsAt) - now <= DAY_MS / 2 ? 'ends today' : '1 day left';
  return `${days} days left`;
}

/** How the line words this computer's sync state; null where "on" says it all. */
const LOCAL_STATE_WORDS: Record<ViewerSyncStatus['state'], string | null> = {
  unconfigured: null,
  unknown: null,
  current: null,
  stale: null,
  'catching-up': 'catching up',
  offline: "can't reach the cloud right now",
  paused: 'paused',
  // `partial` also means only older history is outside the chosen sync scope while recent work is current;
  // records held back are worded from the `stuck` count instead.
  partial: null,
};

/** How the line opens for each account plan (the trial's days are added to its words). */
const PLAN_HEADS: Record<CloudSyncAccountPlan, string> = {
  trial: '☁ Cloud Sync trial',
  paid: '☁ Cloud Sync: on',
  included: '☁ Cloud Sync: on',
  stopped: '☁ Cloud Sync stopped',
};

/**
 * The line, or null when there is nothing to say: a plan without sync on this
 * install, or sync set up with neither a local state nor an account answer yet.
 * `plan` is CLAUDE_MEM_PRO_PLAN; `syncConfigured` is whether this install has a
 * sync token, user and hub.
 */
export function syncStatusLine(plan: string, syncConfigured: boolean, bar: SyncBarState | null, now = Date.now()): string | null {
  const local = bar?.local?.configured ? bar.local : null;
  const saved = bar?.account ?? null;
  // A cached trial answer can outlive the trial. Past its end the plan is unknown (paid or stopped)
  // until cmem.ai answers again, so the line goes without the account.
  const account = saved?.plan === 'trial' && saved.trial && Date.parse(saved.trial.endsAt) <= now ? null : saved;
  const trimmedPlan = plan.trim();
  if (!syncConfigured) {
    // A free install: the standing invitation, where the old trial pitch was.
    if (trimmedPlan !== '' && trimmedPlan !== 'none') return null;
    return `☁ Cloud Sync: off · Connect your agents for sync, free for ${PRO_TRIAL_MAX_DAYS} days: ${TRY_SYNC_URL}`;
  }
  // Sync set up but neither this computer's state nor an account answer (a self-hosted
  // hub, or a worker that has not started syncing): nothing true to say yet.
  if (!local && !account) return null;
  if (account?.plan === 'stopped') {
    return account.actionUrl ? `${PLAN_HEADS.stopped} · Start it again: ${account.actionUrl}` : PLAN_HEADS.stopped;
  }
  const parts: string[] = [];
  parts.push(account?.plan === 'trial' && account.trial
    ? `${PLAN_HEADS.trial}: ${trialDaysLeft(account.trial.endsAt, now)}`
    : PLAN_HEADS[account?.plan ?? 'paid']);
  const stateWord = local ? LOCAL_STATE_WORDS[local.state] : null;
  if (stateWord) parts.push(stateWord);
  const stuck = local && Number.isSafeInteger(local.stuck) && local.stuck > 0 ? local.stuck : 0;
  if (stuck > 0) parts.push(`${plural(stuck, 'record')} ${stuck === 1 ? 'needs' : 'need'} attention`);
  if (local && local.pending > 0) parts.push(`${plural(local.pending, 'record')} waiting to upload`);
  if (account?.memories != null) parts.push(plural(account.memories, 'memory', 'memories'));
  if (account?.devices != null && account.devices > 0) parts.push(plural(account.devices, 'computer'));
  const lastSync = local?.lastSyncAt ?? (account?.lastSyncAt ? Date.parse(account.lastSyncAt) : null);
  // Prompt or workspace traffic can update the sync clock before the first saved memory.
  if (account?.plan === 'trial' && account.memories === 0 && !stateWord && stuck === 0) {
    parts.push('Waiting for a saved memory');
  } else if (lastSync !== null && !stateWord && stuck === 0) parts.push(`synced ${syncedAgo(lastSync, now)}`);
  if (account?.plan === 'trial' && account.trial) {
    if (!account.trial.cardSaved && account.trial.addCardUrl) parts.push(`Add a card, $0 today: ${account.trial.addCardUrl}`);
    else if (account.trial.cardSaved) parts.push('card saved');
  }
  const asksForCard = account?.plan === 'trial' && account.trial && !account.trial.cardSaved && account.trial.addCardUrl;
  if (!asksForCard && account && (account.devices ?? 0) <= 1) parts.push(`Connect your agents: ${CONNECT_AGENTS_URL}`);
  return parts.join(' · ');
}
