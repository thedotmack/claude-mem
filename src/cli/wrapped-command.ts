import { liveActions, wrappedRunProperties } from './wrapped-actions.js';
import { captureCliEvent } from '../services/telemetry/cli-telemetry.js';
import { wrappedTelemetryPermitted } from './wrapped-panel.js';

// Only the launcher owns this pipe. The offline renderer and HTML never send
// telemetry. No input from the pipe or argv is copied to PostHog verbatim.
export async function reportWrappedCommand(trigger: string) {
  if (!['skill', 'cli', 'popup', 'menu'].includes(trigger) ||
      process.stdin.isTTY || !wrappedTelemetryPermitted()) return;
  const interactive = process.argv[4] === 'interactive';
  const layout = process.argv[interactive ? 5 : 4];
  const run = wrappedRunProperties(trigger, layout);
  const capture = (event: string, properties = { trigger }) => captureCliEvent(event, properties, { bypassVolume: true });
  const started = capture('wrapped_2026_started', run);
  // The renderer has a 30s deadline. A vanished launcher can leave a start
  // without a result. Never infer a failure or success from a closed pipe.
  const deadline = setTimeout(() => process.stdin.destroy(), 35000);
  try {
    let result = '';
    for await (const chunk of process.stdin) {
      result += chunk;
      if (result.length > 9) return;
    }
    if (!wrappedTelemetryPermitted()) return;
    switch (result) {
      case 'generated': {
        // The launcher can request an ephemeral action sink. Never wait on
        // external analytics before telling it to open the offline file.
        const generated = capture('wrapped_2026_generated', run);
        if (interactive) {
          const relay = await liveActions(trigger, undefined, layout).catch(() => undefined);
          process.stdout.on('error', () => relay?.close());
          process.stdout.write((relay?.endpoint ?? '') + '\n');
        }
        await generated;
        break;
      }
      case 'empty': await capture('wrapped_2026_empty'); break;
      case 'failed': await capture('wrapped_2026_failed'); break;
    }
  } catch { /* reporting is best effort */ }
  finally {
    clearTimeout(deadline);
    await started;
  }
}
