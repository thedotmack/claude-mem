/**
 * `npx claude-mem telemetry [status|enable|disable]` — manage anonymous usage
 * analytics. Telemetry is ON by default (opt-out): anonymous events only,
 * identified by a random install UUID. Turn it off anytime with
 * `telemetry disable`, CLAUDE_MEM_TELEMETRY=0, or DO_NOT_TRACK=1.
 *
 * Full privacy documentation: https://docs.claude-mem.ai/telemetry
 */

import * as p from '@clack/prompts';
import { styleText } from 'node:util';
import { SEARCH_FALLBACK_REASONS } from '../../services/worker/search/types.js';
import {
  explainTelemetryConsent,
  installIdLinkAllowed,
  loadTelemetryConfig,
  recordTelemetryDecision,
  getTelemetryConfigPath,
  type TelemetryConfig,
  type TelemetryConsentSource,
} from '../../services/telemetry/consent.js';

const DOCS_URL = 'https://docs.claude-mem.ai/telemetry';

const COLLECTED_FIELDS = [
  'version          claude-mem version (e.g. 13.4.2)',
  'os               platform (darwin / linux / win32)',
  'os_version       OS kernel release (e.g. 10.0.22631)',
  'is_wsl           whether running under WSL',
  'arch             CPU architecture (arm64 / x64)',
  'runtime          bun or node',
  'runtime_version  runtime version string',
  'node_version     Node.js version string',
  'duration_ms      how long an operation took',
  'outcome          ok / error / partial / invalid_output / aborted',
  '                 top of mind: answered / no_match / timed_out / cancelled / error / skipped_budget',
  'error_category   coarse error bucket (never a message)',
  'locale           language tag (e.g. en-US)',
  'is_ci            whether running in CI',
  'endpoint         which claude-mem search route (our route names)',
  'ide              installer IDE choice (claude-code / cursor / ...)',
  'provider         LLM provider choice (claude / gemini / openrouter)',
  'runtime_mode     worker or server',
  'wrapped_layout   single / dual for a displayed invitation',
  'delivery_version Wrapped delivery measurement revision',
  'offer_surface    desktop / terminal / text',
  'Personal AI      invitation delivery result, and which button closed it',
  'Wrapped          delivery result and, when explicitly enabled, live recap actions for 3 minutes',
  'trigger          start or heartbeat',
  'count            integer volume (e.g. observations stored)',
  'has_summary      whether a compression produced a summary',
  'is_update        whether an install was an update',
  'interactive      whether the installer ran in a TTY',
  'provider_source  how the installer chose the provider (flag / default / persisted / prompt / browser)',
  'phase            installer OAuth pairing phase (login / enrollment)',
  'install_method   npm / bun / pnpm / yarn (launcher of the CLI)',
  'bun_version / claude_code_version',
  '                 toolchain versions detected during install',
  'mode             active claude-mem mode id',
  'model            model id used for compression',
  'hook             compression trigger (init / ingest / summarize)',
  'observation_type / obs_type_*   observation type buckets (counts only)',
  'compression_ms / tokens_input / tokens_output / compression_ratio',
  '                 latency + real token usage of one compression call',
  'cost_usd         provider-reported cost of one compression call (USD)',
  'endpoint_class   openrouter.ai vs custom gateway (enum)',
  'observation_count / session_count / timeline_depth_days / has_session_summary',
  '                 depth of one context injection',
  'tokens_injected / tokens_saved_vs_naive / search_strategy',
  '                 token economics of one context injection',
  'db_observation_count / db_session_count / db_summary_count / db_project_count',
  '                 total rows in your local memory DB (counts only)',
  'db_size_mb       memory database file size in MB',
  'install_age_days / days_since_last_obs / obs_count_7d / obs_count_30d',
  '                 install age and recent activity, in days/counts',
  'result_count     how many results a search returned (never the query)',
  'vector_available whether the vector leg answered the search',
  `fallback_reason  ${SEARCH_FALLBACK_REASONS.join(' / ')}`,
  'invalid_output_class   xml / idle / prose (never the output)',
  'consecutive_invalid_outputs   legacy unusable-output counter',
  'respawn_triggered      legacy recovery flag for old invalid-output restarts',
  'abort_reason     idle / shutdown / overflow / restart_guard / quota / rate_limit / auth / provider_switch / deadline_exceeded / output_retry / drift / none',
  'top_abort_reason the most common abort_reason in a session rollup (same enum)',
  'previous_shutdown      crash / clean / unknown (detected at worker start)',
  'previous_uptime_seconds / uptime_seconds',
  '                 worker uptime in whole seconds (previous run / at stop)',
  'shutdown_reason  stop / restart / signal / idle',
  'process_rss_mb / heap_used_mb   worker memory, integer megabytes',
  'hook_type        context / session-init / observation / summarize / session-end / file-context',
  'error_mode       worker_unavailable / blocking_error (never a message)',
  'worker_failure_reason   observed port, ownership, budget, readiness or spawn outcome (closed list)',
  'consecutive_failures   hook failures in a row (the fail-loud counter)',
  'threshold_tripped      whether the fail-loud threshold was reached',
  'pre_latch_state        the counter was last written by a version older than the fail-loud latch',
  'skill_id         first-party plugin/skills name or other (never a third-party name)',
  'skill_source     first_party / third_party',
  'skill_trigger    tool (Skill tool) / prompt (typed /skill)',
  'wire_routes_count / wire_requests_relayed_count / wire_capture_events_count / wire_rewrites_applied_count',
  '                 wire gateway counters (never a body, URL, path or header)',
  'feature          closed id: a CLI command, an MCP tool name (or other), or a worker action',
  'corpus_action    build / list / get / delete / rebuild / prime / query / reprime',
  'question_length  short / medium / long (never the question)',
  'source           mac / photon / replay',
  'setting          observe_on / observe_off / focus / default_focus / contacts / connect',
  'access           ok / missing / no-permission / unreadable / unknown',
  'transport        json / sse',
  'shown_count      top-of-mind lines shown, summed per day (each prompt shows 0-3)',
  'track            Cloud Sync panel shown: billing / connect',
  'runway_bucket    trial days left: le_10d / d11_14 / gt_14d',
  'memory_bucket    saved memories band: 0 / 1_49 / 50_199 / 200_999 / 1000_plus',
  'trial_era        pre_pr770 / post_pr770, from the trial end date',
  'header_arm       panel headline version: H1 / H2',
  'cta_arm          panel button version: keep_syncing / add_card',
  'wait_*           prompts per top-of-mind wait band per day: under_1s / 1_to_2s / 2_to_3s / 3_to_5s / 5_to_10s / 10s_plus',
  'counts and flags for corpus size, filter shape, and Messages windows',
  '                 (observation_count, token_estimate, message_count, chat_count, …)',
  '                 never names, numbers, questions, answers, or message text',
];

const EVENT_NAMES = [
  'install_completed',
  'install_failed',
  'installer_oauth_started',
  'installer_oauth_completed',
  'installer_oauth_timeout',
  'installer_oauth_start_failed',
  'trial_activated',
  'uninstall_completed',
  'auto_update_applied',
  'auto_update_failed',
  'worker_started',
  'worker_start_failed',
  'worker_stopped',
  'supervisor_registry_degraded',
  'usage_limit_hit',
  'observer_turn_rollup',
  'context_injected_rollup',
  'context_read_timed_out',
  'work_state_usage_rollup',
  'search_performed',
  'skill_invoked',
  'wrapped_2026_delivery',
  'wrapped_2026_action',
  'wrapped_2026_popup_shown',
  'wrapped_2026_started',
  'wrapped_2026_generated',
  'wrapped_2026_empty',
  'wrapped_2026_failed',
  'personal_ai_invite_delivery',
  'personal_ai_invite_shown',
  'hook_failed',
  'wire_gateway_started',
  'work_view_opened',
  'work_view_switched',
  'work_view_hosted_plans_viewed',
  'setup_step_viewed',
  'setup_step_transitioned',
  'setup_step_action',
  'setup_step_error',
  'setup_page_hidden',
  'setup_completed',
  'historical_activity',
  'install_inferred',
  'corpus_used',
  'messages_observer_started',
  'messages_observer_stopped',
  'messages_window',
  'messages_chats_listed',
  'messages_checked',
  'messages_settings',
  'cli_command',
  'mcp_tool_used',
  'feature_used',
  'top_of_mind_asked',
  'top_of_mind_corpus',
  'top_of_mind_layer3',
  'cloud_sync_panel_delivery',
  'cloud_sync_panel_action',
  '$exception (redacted error type, message, and stack)',
];

const SOURCE_LABELS: Record<TelemetryConsentSource, string> = {
  DO_NOT_TRACK: 'DO_NOT_TRACK environment variable',
  env: 'CLAUDE_MEM_TELEMETRY environment variable',
  config: 'telemetry.json config file',
  default: 'default (on — no opt-out recorded)',
};

function turnOffHint(source: TelemetryConsentSource): string {
  return source === 'env'
    ? 'Unset that variable, or set it to 0, to turn telemetry off.'
    : 'Turn it off: npx claude-mem telemetry disable';
}

function printTelemetryUsage(): void {
  console.error(`Usage: ${styleText('bold', 'npx claude-mem telemetry [status|enable|disable]')}`);
  console.error('  status   Show whether telemetry is on and which setting decided it (default)');
  console.error('  enable   Turn anonymous usage analytics back on (interactive)');
  console.error('  disable  Opt out of telemetry');
  console.error(`Docs: ${DOCS_URL}`);
}

export function accountLinkStatus(env: NodeJS.ProcessEnv, config: TelemetryConfig | null): string {
  if (installIdLinkAllowed(env, config)) {
    return `allowed (opted in ${config?.accountLink?.at ?? ''}); install ID may be linked to your verified cmem.ai account`;
  }
  const { enabled, source } = explainTelemetryConsent(env, config);
  if (!enabled && source === 'DO_NOT_TRACK') {
    return 'not linked (DO_NOT_TRACK is set; telemetry is off)';
  }
  if (!enabled && source === 'env') {
    return 'not linked (CLAUDE_MEM_TELEMETRY turns telemetry off)';
  }
  return 'not linked (default — run `npx claude-mem telemetry enable` to opt in)';
}

function runTelemetryStatus(): void {
  // Status is read-only: it must never create telemetry.json as a side effect.
  const config = loadTelemetryConfig();
  const { enabled, source } = explainTelemetryConsent(process.env, config);

  const state = enabled ? styleText('green', 'ENABLED') : styleText('yellow', 'DISABLED');
  console.log(`${styleText('bold', 'Telemetry:')} ${state}`);
  console.log(`${styleText('bold', 'Decided by:')} ${SOURCE_LABELS[source]}`);
  if (config?.installId) {
    const idNote = installIdLinkAllowed(process.env, config)
      ? '(random UUID, opt-in account link enabled)'
      : '(random UUID, not linked to your account)';
    console.log(`${styleText('bold', 'Install ID:')} ${config.installId} ${styleText('dim', idNote)}`);
  } else if (config) {
    console.log(`${styleText('bold', 'Install ID:')} ${styleText('dim', 'none recorded')}`);
  } else {
    console.log(`${styleText('bold', 'Install ID:')} ${styleText('dim', 'none (no telemetry config has been written)')}`);
  }
  console.log(`${styleText('bold', 'Account link:')} ${accountLinkStatus(process.env, config)}`);
  console.log(`${styleText('bold', 'Config file:')} ${getTelemetryConfigPath()}`);
  console.log(`${styleText('bold', 'Docs:')} ${DOCS_URL}`);
}

async function runTelemetryEnable(): Promise<void> {
  if (!process.stdin.isTTY) {
    console.error(styleText('red', 'telemetry enable requires an interactive terminal (consent prompt).'));
    console.error(`Read what is collected first: ${DOCS_URL}`);
    process.exit(1);
  }

  p.intro(styleText(['bgBlue', 'white'], ' claude-mem telemetry '));

  p.note(
    [
      'Usage events identified by a random install UUID (linked to your cmem.ai account only if you opt in below):',
      ...EVENT_NAMES.map((name) => `  ${name}`),
      '',
      'Each event carries ONLY these fields:',
      ...COLLECTED_FIELDS.map((line) => `  ${line}`),
      '',
      'Plus coarse location (country / region / city), derived server-side',
      'at ingest from the request IP — the raw IP is discarded, never stored.',
      '',
      'NEVER collected — not now, not ever:',
      '  prompts or conversation content, file paths, source code,',
      '  project names, git remotes, search queries,',
      '  IP addresses, hardware IDs, env values, emails.',
      '',
      `Full details: ${DOCS_URL}`,
    ].join('\n'),
    'What telemetry collects'
  );

  if (process.env.DO_NOT_TRACK && process.env.DO_NOT_TRACK !== '0' && process.env.DO_NOT_TRACK !== 'false') {
    p.log.warn(
      'DO_NOT_TRACK is set in your environment. It overrides everything: telemetry will remain OFF even after enabling here.'
    );
  }

  const shouldEnable = await p.confirm({
    message: 'Enable usage telemetry?',
    initialValue: true,
  });

  if (p.isCancel(shouldEnable) || !shouldEnable) {
    // Declining records nothing, and telemetry is on until someone turns it off.
    const { enabled, source } = explainTelemetryConsent(process.env, loadTelemetryConfig());
    p.cancel(
      enabled
        ? `Nothing was written. Telemetry is still ON, decided by: ${SOURCE_LABELS[source]}. ${turnOffHint(source)}`
        : 'Telemetry remains disabled. Nothing was written.'
    );
    return;
  }

  const shouldLink = await p.confirm({
    message: 'Also link this install ID to your cmem.ai Cloud Sync account? (Optional — default is No)',
    initialValue: false,
  });
  const accountLink = !p.isCancel(shouldLink) && shouldLink === true;

  recordTelemetryDecision(true, { accountLink });

  p.log.success(
    accountLink
      ? `Telemetry enabled with account linking. Config: ${getTelemetryConfigPath()}`
      : `Telemetry enabled (install ID not linked to your account). Config: ${getTelemetryConfigPath()}`
  );
  p.outro(`Change your mind anytime: ${styleText('cyan', 'npx claude-mem telemetry disable')}`);
}

function runTelemetryDisable(): void {
  recordTelemetryDecision(false);

  const { enabled, source } = explainTelemetryConsent(process.env, loadTelemetryConfig());
  if (enabled) {
    console.log(styleText('yellow', `Opt-out saved, but telemetry is still ON, decided by: ${SOURCE_LABELS[source]}. ${turnOffHint(source)}`));
  } else {
    console.log(styleText('green', 'Telemetry disabled.'));
  }
  console.log(`${styleText('bold', 'Config file:')} ${getTelemetryConfigPath()}`);
}

export async function runTelemetryCommand(argv: string[] = []): Promise<void> {
  const subCommand = argv[0]?.toLowerCase() ?? 'status';

  switch (subCommand) {
    case 'status':
      runTelemetryStatus();
      break;
    case 'enable':
      await runTelemetryEnable();
      break;
    case 'disable':
      runTelemetryDisable();
      break;
    default:
      console.error(styleText('red', `Unknown telemetry subcommand: ${subCommand}`));
      printTelemetryUsage();
      process.exit(1);
  }
}
