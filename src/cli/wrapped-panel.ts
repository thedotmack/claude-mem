import { existsSync } from 'node:fs';
import { join } from 'node:path';
import campaigns from '../../plugin/skills/2026/scripts/campaigns.json';
import panelFailures from '../../plugin/skills/2026/scripts/panel-failures.json';
import statsFailures from '../../plugin/skills/2026/scripts/stats-failures.json';
import { captureCliEvent } from '../services/telemetry/cli-telemetry.js';
import { openPersonalAi } from './personal-ai-open.js';
import { getWorkerPort } from '../shared/worker-utils.js';
import { getOrCreateAnonymousDistinctId, getTelemetryConfigPath, loadTelemetryConfig, resolveTelemetryConsent } from '../services/telemetry/consent.js';

// The detached panel returns one native result, when acted on or the owner closes.
// This keeps each action paired with exactly one impression. The enclosing
// hook's offer, ledger claim and terminal text are never evidence of display.
export function panelOutcome(result: string) {
  return outcomeFor(campaigns.wrapped, result);
}
type Campaign = typeof campaigns[keyof typeof campaigns];
function outcomeFor(campaign: Campaign, result: string): string | null {
  return Object.entries(campaign.outcomes).find(([choice]) => choice === result)?.[1] ?? null;
}
// Each host command belongs to one invitation, so it also names the events.
const campaignFor = (command: string): Campaign | undefined =>
  Object.values(campaigns).find(({ claude, codex }) => command === claude || command === codex);

export function wrappedTelemetryPermitted() {
  try {
    if (process.env.CI || process.env.CMEM_REVIEW_NO_OPEN === '1') return false;
    let config = loadTelemetryConfig();
    // A concurrent first launch can finish writing between the two reads.
    if (!config && existsSync(getTelemetryConfigPath())) {
      config = loadTelemetryConfig();
      if (!config) return false;
    }
    return resolveTelemetryConsent(process.env, config);
  } catch { return false; }
}

type NativePanel = (
  args: string[],
  onResult: (result: string, layout?: string) => boolean,
  onFailure: (category: string) => void,
  openMine: () => Promise<boolean>,
  workerPort: () => number,
) => void | string | Promise<string>;

// Keep reason values closed. No native output, command lines, profile
// paths, per-session IDs or counts cross this boundary.
const checkResults = new Set([
  'no_database', 'stopped', 'cooldown', 'not_due', 'text_only', 'text_pending',
  'fallback_offered', 'context_full',
  'in_flight', 'stats_pending', 'stats_failed', 'empty', 'unavailable',
  'suppressed', 'not_visible', 'no_window', 'not_foreground', 'helper_failed', 'superseded',
]);
const failureCategories = new Set(Object.values(panelFailures));
const statsCategories = new Set(Object.keys(statsFailures));

export async function reportDelivery(args: string[], reason: unknown, category?: unknown) {
  const [host, command, , , compact] = args;
  const campaign = campaignFor(command);
  if (!wrappedTelemetryPermitted() || typeof reason !== 'string' ||
      !checkResults.has(reason) || !campaign) return;
  // Concurrent first checks can race to create the anonymous ID. Retry
  // only local initialization in this detached reporter, never the POST.
  // Never break another writer's lock or bypass a changed opt-out.
  if (process.env.CLAUDE_MEM_TELEMETRY_DEBUG !== '1' && !loadTelemetryConfig()?.anonymousId) {
    for (const delay of [0, 15, 45, 90]) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      if (!wrappedTelemetryPermitted()) return;
      try { getOrCreateAnonymousDistinctId(); break; }
      catch { if (delay === 90) return; }
    }
  }
  if (!wrappedTelemetryPermitted()) return;
  await captureCliEvent(campaign.delivery, {
    ...panelProperties(host, command, compact), outcome: reason,
    ...(typeof category === 'string' && ((reason === 'helper_failed' && failureCategories.has(category)) ||
      (reason === 'stats_failed' && statsCategories.has(category)))
      ? { error_category: category } : {}),
  }, { bypassVolume: true });
}

function panelProperties(host: string, command: string, compact: string) {
  const desktop = ['Claude', 'Codex', 'com.anthropic.claudefordesktop', 'com.openai.codex'].includes(host);
  return {
    delivery_version: 'v2',
    ide: command.startsWith('/') ? 'claude-code' : 'codex',
    offer_surface: !host ? 'text' : desktop ? 'desktop' : 'terminal',
    trigger: compact === 'compact' ? 'compact' : 'startup',
  };
}

// Exactly one terminal result per native check. A visible result uses
// the original event so existing dashboards do not double count it.
export async function runWrappedPanel(
  args: string[],
  show: NativePanel = require(join(__dirname, '..', 'skills', '2026', 'scripts', 'announcement-panel.mjs')).showPanel,
) {
  const [host, command, , , compact] = args;
  const campaign = campaignFor(command) ?? campaigns.wrapped;
  const consent = wrappedTelemetryPermitted();
  let delivery: Promise<void> | undefined;
  let impression: Promise<void> | undefined;
  let reason: unknown;
  let category: unknown;
  try {
    reason = await show(args, (result, layout) => {
      // Record reach immediately for long-lived invitations. Keep this
      // diagnostic separate from the one final popup outcome.
      if (result === 'visible' && !impression && !delivery && consent && wrappedTelemetryPermitted()) {
        impression = captureCliEvent(campaign.delivery, {
          ...panelProperties(host, command, compact), outcome: 'visible',
          ...(layout === 'single' || layout === 'dual' ? { wrapped_layout: layout } : {}),
        }, { bypassVolume: true }).catch(() => {});
        return false;
      }
      const outcome = outcomeFor(campaign, result);
      if (!outcome || delivery || !consent || !wrappedTelemetryPermitted()) return false;
      delivery = captureCliEvent(campaign.shown, {
        ...panelProperties(host, command, compact), outcome,
        ...(layout === 'single' || layout === 'dual' ? { wrapped_layout: layout } : {}),
      }, { bypassVolume: true });
      return true;
    }, failure => { category = failure; }, openPersonalAi, getWorkerPort);
  } catch { reason = 'unavailable'; }
  if (impression) await impression;
  if (delivery) await delivery;
  else if (consent && !impression && args[5] === 'prepare') await reportDelivery(args, reason, category);
}
