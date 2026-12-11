/**
 * Closed, content-free contract for the local installer's screens. `savings` (the hosted upsell) is no longer a setup
 * screen: the page never routes to it (setup-flow.ts RoutedSetupStep). It stays in this list because the worker's
 * event check below takes the list from here and events already sent name it. Work View's hosted offer comes after
 * setup, so it counts its "See plans and pricing" click as a usage event instead (usage.ts sendHostedPlansViewed).
 */
export const SETUP_STEPS = ['install', 'scan', 'reveal', 'choice', 'checkout', 'savings', 'finish-setup', 'import', 'launch', 'workspace'] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

// The funnel's states as they cross between the installer, the worker and the setup page. Each has its one
// definition here, in the only module all three can load: the worker's files and request checks and the page's
// types use these, so a state added on one side cannot be missing on another.

/** Where memory lives: on this computer (`home`) or on the go through cmem.ai (`go`). */
export const SETUP_BRANCHES = ['home', 'go'] as const;
export type SetupBranch = (typeof SETUP_BRANCHES)[number];

/** Who generates memories: CMEM Pro (hosted) or the person's own token plan. */
export const SETUP_MEMORY_BILLINGS = ['hosted', 'existing'] as const;
export type SetupMemoryBilling = (typeof SETUP_MEMORY_BILLINGS)[number];

/** The standalone Cloud Sync offers. Hosted generation is a separate purchase. */
export const SETUP_CLOUD_SYNC_OFFERS = ['cloud_sync_monthly', 'cloud_sync_annual'] as const;
export type SetupCloudSyncOffer = (typeof SETUP_CLOUD_SYNC_OFFERS)[number];
/** Older servers must not silently substitute their bundled Pro checkout. */
export const CLOUD_SYNC_SETUP_CONTRACT = 1 as const;
export const PRIVATE_WORK_VIEW_URL = 'https://cmem.ai/work';
/** Billing, cancel, card, plan and synced devices live on cmem.ai's account page. */
export const CMEM_ACCOUNT_URL = 'https://cmem.ai/account';
export const DEFAULT_CLOUD_SYNC_OFFER: SetupCloudSyncOffer = 'cloud_sync_monthly';

/** Account signup is independent of device pairing. A flow ID is optional, and
 * may only come from the existing consented setup telemetry context. The
 * server treats this URL's installer attribution as a hint, not device proof. */
export function independentCloudSyncTrialUrl(setupFlowId?: string | null): string {
  const url = new URL('https://cmem.ai/cloud-sync/start');
  url.searchParams.set('offer', DEFAULT_CLOUD_SYNC_OFFER);
  url.searchParams.set('flow', 'account_first');
  url.searchParams.set('trial_entry', 'installer_terminal');
  if (isSetupId(setupFlowId)) url.searchParams.set('setup_flow_id', setupFlowId);
  return url.toString();
}
export const CLOUD_SYNC_OFFER_TERMS: Record<SetupCloudSyncOffer, { interval: 'month' | 'year'; cents: number; trialDays: number }> = {
  cloud_sync_monthly: { interval: 'month', cents: 1200, trialDays: 30 },
  cloud_sync_annual: { interval: 'year', cents: 9900, trialDays: 0 },
};

/** Missing offers on old hosted choices remain the legacy bundle; own-provider Cloud defaults to monthly. */
export function setupCloudSyncOffer(choice: { branch: SetupBranch; memoryBilling: SetupMemoryBilling; cloudSyncOffer?: SetupCloudSyncOffer }): SetupCloudSyncOffer | undefined {
  return choice.branch === 'go' && choice.memoryBilling === 'existing'
    ? choice.cloudSyncOffer ?? DEFAULT_CLOUD_SYNC_OFFER
    : undefined;
}

/**
 * "Keep Cloud Sync on?": asked when someone whose Cloud Sync is on picks memory on this computer (At Home on the
 * setup page, or the Claude plan in the terminal). Which AI writes memory and whether it syncs are separate choices,
 * and memory leaving the machine must never change silently, so the page and the terminal ask in the same words.
 */
export const CLOUD_SYNC_KEEP_DECISIONS = ['keep', 'turn-off'] as const;
export type CloudSyncKeepDecision = (typeof CLOUD_SYNC_KEEP_DECISIONS)[number];
export const CLOUD_SYNC_KEEP_QUESTION = {
  title: 'Keep Cloud Sync on?',
  detail: 'Your memory runs on this computer either way. Cloud Sync copies it to your other machines.',
} as const;
export const CLOUD_SYNC_KEEP_LABELS: Record<CloudSyncKeepDecision, string> = {
  keep: 'Keep syncing',
  'turn-off': 'Turn off Cloud Sync',
};
/** Where Cloud Sync comes from (cloudSyncSource in setup-state.ts says how it is worked out). */
export const CLOUD_SYNC_SOURCES = ['off', 'settings', 'env'] as const;
export type CloudSyncSource = (typeof CLOUD_SYNC_SOURCES)[number];
export function isCloudSyncSource(value: unknown): value is CloudSyncSource {
  return (CLOUD_SYNC_SOURCES as readonly unknown[]).includes(value);
}

/**
 * Printed instead of turning sync off when settings.json cannot: 'kept' and 'turn-off' when environment variables
 * supply Cloud Sync (cloudSyncSource 'env'); 'worker-env' when the setup page saw sync on but this installer's own
 * environment and settings do not, so it is most likely set in the worker's environment. One definition per case.
 */
export const CLOUD_SYNC_ENV_CASES = ['kept', 'turn-off', 'worker-env'] as const;
export type CloudSyncEnvCase = (typeof CLOUD_SYNC_ENV_CASES)[number];
const CLOUD_SYNC_ENV_VARS = 'CLAUDE_MEM_CLOUD_SYNC_TOKEN, CLAUDE_MEM_CLOUD_SYNC_USER_ID, CLAUDE_MEM_CLOUD_SYNC_HUB_URL';
export const CLOUD_SYNC_ENV_NOTES: Record<CloudSyncEnvCase, string> = {
  kept: `Cloud Sync stays on; it comes from environment variables (${CLOUD_SYNC_ENV_VARS}). To turn it off, unset them where they are set, then run npx claude-mem restart.`,
  'turn-off': `Cloud Sync is still on: it comes from environment variables (${CLOUD_SYNC_ENV_VARS}). To turn it off, unset them where they are set, then run npx claude-mem restart.`,
  'worker-env': `Cloud Sync may still be on: the setup page saw it on, but this installer does not, so it is probably set in the worker's environment (${CLOUD_SYNC_ENV_VARS}). To turn it off, unset them where the worker is started (its shell profile or service definition), then run npx claude-mem restart.`,
};
/** `turnOffAsked`: the person chose "Turn off Cloud Sync". */
export function cloudSyncEnvNote(turnOffAsked: boolean): string {
  return CLOUD_SYNC_ENV_NOTES[turnOffAsked ? 'turn-off' : 'kept'];
}

/**
 * Printed when a run cannot ask (no terminal, an agent shell, an older setup page): sync stays on. `settingsPath` is
 * the real settings file (USER_SETTINGS_PATH), which CLAUDE_MEM_DATA_DIR can move away from ~/.claude-mem.
 */
export function cloudSyncKeptNote(settingsPath: string): string {
  return `Cloud Sync stays on; turn it off any time by setting CLAUDE_MEM_CLOUD_SYNC_TOKEN to "" in ${settingsPath}, then running npx claude-mem restart.`;
}

/**
 * What the installer has done with the browser's choice. Phase 8 (checkout) picks up from `go-awaiting-checkout`:
 * the installer holds the started pairing in memory and waits for the checkout request.
 */
export const SETUP_INSTALLER_STAGES = ['waiting-for-choice', 'home-ready', 'go-kept-existing-pro', 'go-awaiting-checkout', 'failed'] as const;
export type SetupInstallerStage = (typeof SETUP_INSTALLER_STAGES)[number];

/**
 * On The Go checkout (funnel Phase 8). The page asks (`requested`, counted so a second ask reopens the checkout);
 * the installer runs the existing pairing checkout and reports `waiting`, then `paid` or `failed`.
 */
export type SetupCheckoutState = 'requested' | 'waiting' | 'paid' | 'failed';

/**
 * The device code cmem.ai issues with a pairing: XXXX-XXXX from ABCDEFGHJKMNPQRSTVWXYZ23456789. One definition for
 * the installer's check of cmem.ai's answer and the worker's check of what the installer reports.
 */
export const SETUP_DEVICE_CODE_PATTERN = /^[A-HJ-KM-NP-TV-Z2-9]{4}-[A-HJ-KM-NP-TV-Z2-9]{4}$/;

/** The funnel shows until `complete`, for new installs and upgrades alike. */
export type SetupStatus = 'pending' | 'complete';

/**
 * The prompt scan (services/prompt-import/setup-scan.ts, the only writer):
 *
 *   idle → reading → checking → saving ─┬→ awaiting-consent ─┬→ uploading → done
 *                                       │                    └→ done        (the person keeps the prompts local)
 *                                       ├→ uploading → done                 (no prompts, so nothing to ask about)
 *                                       └→ done                             (no extractor is set)
 *   saving → organizing → done, or awaiting-consent if the owner's inference cannot finish
 *   organizing → done also when the wait limit passes: the refresh then runs in the background
 *   reading, checking, saving, organizing, awaiting-consent, uploading → failed
 *   done, failed → reading                                                  (the next start)
 *
 * `checking` is entered only when the transcript scan reports it.
 */
export type SetupScanPhase = 'idle' | 'reading' | 'checking' | 'saving' | 'organizing' | 'awaiting-consent' | 'uploading' | 'done' | 'failed';

/**
 * The history upload (services/setup/history-import.ts, the only writer):
 *
 *   idle → running ─┬→ done
 *                   ├→ failed    (a batch could not be sent, or cmem.ai refused or did not acknowledge it)
 *                   └→ stopped   (the person pressed Stop: no request starts after it)
 *   done, failed, stopped → running   (only the person's next start; nothing restarts it by itself)
 *
 * A start that cannot read the database goes to `failed` without running.
 */
export const HISTORY_IMPORT_RUN_STATES = ['idle', 'running', 'stopped', 'done', 'failed'] as const;
export type HistoryImportRunState = (typeof HISTORY_IMPORT_RUN_STATES)[number];

/**
 * The rule callers ask: whether the upload is running, so it can still send to cmem.ai. The installer holds a worker
 * restart for it, and the setup page keeps its import screen up for it.
 */
export function historyImportRunning(state: HistoryImportRunState): boolean {
  return state === 'running';
}

/**
 * Observations in one request of the history upload, the most a request carries: small enough for one cmem.ai
 * serverless request each (the reason history-import.ts has given since the funnel shipped). One definition for the
 * upload and for setup's sample, which reports Stop's batch on its way the way the upload does.
 */
export const HISTORY_IMPORT_BATCH = 100;
/** Owner-approved cap on setup's one hosted upload: the largest measured export was 262 KB, and all exports fit one
 * 1M-context call. Cloud enforces this against both compressed and uncompressed bytes, plus its offline 400k-token
 * budget. One definition for the worker's refusal (hosted-intent.ts) and the consent step's warning. */
export const INTENT_MAX_UPLOAD_BYTES = 2 * 1024 * 1024;
/** `view_hosted_plans`: a click on "See plans and pricing" on the savings screen, which setup no longer shows; events
 * already sent name it. Work View's hosted offer counts the same click as `work_view_hosted_plans_viewed` (usage.ts). */
export const SETUP_ACTIONS = ['choose_memory', 'choice_committed', 'open_checkout', 'view_hosted_plans', 'start_import', 'skip_import', 'retry_scan', 'upload_allowed', 'upload_skipped'] as const;
export type SetupAction = (typeof SETUP_ACTIONS)[number];
export const SETUP_ERRORS = ['scan_failed', 'scan_retry_failed', 'upload_consent_failed', 'upload_too_large', 'usage_preference_failed', 'choice_failed', 'checkout_failed', 'installer_failed', 'import_failed', 'complete_failed'] as const;
export type SetupError = (typeof SETUP_ERRORS)[number];
export type SetupEventName = 'setup_step_viewed' | 'setup_step_transitioned' | 'setup_step_action' | 'setup_step_error' | 'setup_page_hidden' | 'setup_completed';
/** Version 2 moves checkout ahead of the usage screen and offers the monthly trial directly on Reveal. */
export const SETUP_FUNNEL_VERSION = 2 as const;
export interface SetupEvent {
  event: SetupEventName;
  event_id: string;
  setup_flow_id: string;
  setup_funnel_version: 1 | typeof SETUP_FUNNEL_VERSION;
  visit_id: string;
  step: SetupStep;
  branch: SetupBranch;
  already_pro: boolean;
  branch_confirmed: boolean;
  occurred_at: number;
  to_step?: SetupStep | 'complete';
  direction?: 'forward' | 'back';
  action?: SetupAction;
  cloud_sync_offer?: SetupCloudSyncOffer;
  error_code?: SetupError;
}
export interface SetupTelemetryContext { setup_flow_id: string; already_pro: boolean }
export const isSetupId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const member = <T extends string>(values: readonly T[], value: unknown): value is T => typeof value === 'string' && values.includes(value as T);

/** Reject unknown keys rather than allowing prompts, URLs or errors to ride along. */
export function parseSetupEvent(value: unknown): SetupEvent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const base = ['event', 'event_id', 'setup_flow_id', 'setup_funnel_version', 'visit_id', 'step', 'branch', 'already_pro', 'branch_confirmed', 'occurred_at'];
  const extra = v.event === 'setup_step_transitioned' ? ['to_step', 'direction'] : v.event === 'setup_step_action' ? ['action', 'cloud_sync_offer'] : v.event === 'setup_step_error' ? ['error_code'] : [];
  if (!member(['setup_step_viewed', 'setup_step_transitioned', 'setup_step_action', 'setup_step_error', 'setup_page_hidden', 'setup_completed'], v.event)
    || Object.keys(v).some(key => !base.includes(key) && !extra.includes(key))
    || !isSetupId(v.event_id) || !isSetupId(v.setup_flow_id) || !isSetupId(v.visit_id)
    || (v.setup_funnel_version !== 1 && v.setup_funnel_version !== SETUP_FUNNEL_VERSION) || !member(SETUP_STEPS, v.step)
    || !member(SETUP_BRANCHES, v.branch) || typeof v.already_pro !== 'boolean' || typeof v.branch_confirmed !== 'boolean'
    || typeof v.occurred_at !== 'number' || !Number.isSafeInteger(v.occurred_at) || v.occurred_at <= 0) return null;
  if (v.event === 'setup_step_transitioned' && ((!member(SETUP_STEPS, v.to_step) && v.to_step !== 'complete') || !member(['forward', 'back'], v.direction) || v.to_step === v.step)) return null;
  if (v.event === 'setup_step_action' && !member(SETUP_ACTIONS, v.action)) return null;
  if (v.cloud_sync_offer !== undefined && (v.branch !== 'go' || !member(SETUP_CLOUD_SYNC_OFFERS, v.cloud_sync_offer))) return null;
  if (v.event === 'setup_step_error' && !member(SETUP_ERRORS, v.error_code)) return null;
  if ((v.event === 'setup_completed' || v.to_step === 'complete') && (v.step !== 'workspace' || (v.to_step === 'complete' && v.direction !== 'forward'))) return null;
  return v as unknown as SetupEvent;
}
