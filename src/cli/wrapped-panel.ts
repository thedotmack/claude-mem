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

// Run only in the detached Bun process. Never import the worker or send
// the native argument vector (which contains the user's local stats).
export async function runWrappedPanel(
  args: string[],
  show: NativePanel = require(join(__dirname, '..', 'skills', '2026', 'scripts', 'announcement-panel.mjs')).showPanel,
) {
  const [host, command, , , compact] = args;
  const desktop = ['Claude', 'Codex', 'com.anthropic.claudefordesktop', 'com.openai.codex'].includes(host);
  const consent = wrappedTelemetryPermitted();
  let delivery: Promise<void> | undefined;
  await show(args, result => {
    const outcome = panelOutcome(result);
    if (!outcome || delivery || !consent || !wrappedTelemetryPermitted()) return false;
    delivery = captureCliEvent('wrapped_2026_popup_shown', {
      ide: command === '/2026' ? 'claude-code' : 'codex',
      offer_surface: desktop ? 'desktop' : 'terminal',
      trigger: compact === 'compact' ? 'compact' : 'startup',
      outcome,
    }, { bypassVolume: true });
    return true;
  });
  await delivery;
}
