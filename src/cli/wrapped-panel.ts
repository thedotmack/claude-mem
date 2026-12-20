import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { captureCliEvent } from '../services/telemetry/cli-telemetry.js';
import { getTelemetryConfigPath, loadTelemetryConfig, resolveTelemetryConsent } from '../services/telemetry/consent.js';

// The detached panel returns one native result, including when it times out.
// This keeps each action paired with exactly one impression. The enclosing
// hook's offer, ledger claim and terminal text are never evidence of display.
export function panelOutcome(result: string) {
  switch (result) {
    case 'shown': return 'closed';
    case 'open': return 'view_recap';
    case 'thread': return 'support_x';
    case 'dismiss': return 'dismissed';
    default: return null;
  }
}

export function wrappedTelemetryPermitted() {
  try {
    const config = loadTelemetryConfig();
    if (!config && existsSync(getTelemetryConfigPath())) return false;
    return !process.env.CI && process.env.CMEM_REVIEW_NO_OPEN !== '1' &&
      resolveTelemetryConsent(process.env, config);
  } catch { return false; }
}

type NativePanel = (args: string[], onResult: (result: string) => boolean) => void | string | Promise<string>;

// Keep reason values closed. No native output, command lines, profile
// paths, per-session IDs or counts cross this boundary.
const checkResults = new Set([
  'no_database', 'stopped', 'cooldown', 'not_due', 'text_only', 'text_pending',
  'in_flight', 'stats_pending', 'stats_failed', 'empty', 'unavailable',
  'suppressed', 'not_visible', 'no_window', 'not_foreground', 'helper_failed', 'superseded',
]);

export async function reportDelivery(args: string[], reason: unknown) {
  const [host, command, , , compact] = args;
  if (!wrappedTelemetryPermitted() || typeof reason !== 'string' ||
      !checkResults.has(reason) || !['/2026', '$claude-mem:2026'].includes(command)) return;
  await captureCliEvent('wrapped_2026_delivery', {
    ...panelProperties(host, command, compact), outcome: reason,
  }, { bypassVolume: true });
}

function panelProperties(host: string, command: string, compact: string) {
  const desktop = ['Claude', 'Codex', 'com.anthropic.claudefordesktop', 'com.openai.codex'].includes(host);
  return {
    delivery_version: 'v2',
    ide: command === '/2026' ? 'claude-code' : 'codex',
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
  const consent = wrappedTelemetryPermitted();
  let delivery: Promise<void> | undefined;
  let reason: unknown;
  try {
    reason = await show(args, result => {
      const outcome = panelOutcome(result);
      if (!outcome || delivery || !consent || !wrappedTelemetryPermitted()) return false;
      delivery = captureCliEvent('wrapped_2026_popup_shown', {
        ...panelProperties(host, command, compact), outcome,
      }, { bypassVolume: true });
      return true;
    });
  } catch { reason = 'unavailable'; }
  if (delivery) await delivery;
  else if (consent && args[5] === 'prepare') await reportDelivery(args, reason);
}
