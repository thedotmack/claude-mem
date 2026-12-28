/**
 * Thin entry for `claude-mem hook <platform> <event>`, built to
 * plugin/scripts/hook-service.cjs.
 *
 * Every agent hook is a short-lived process. Loading the whole worker bundle
 * for it costs ~0.3 s of parse time and ~120 MB per hook; with several agents
 * starting at once that is the dominant CPU cost. This bundle carries only the
 * hook pipeline. The compiled launcher (src/launcher/claude-mem-launcher.ts)
 * and plugin/scripts/bun-runner.js run it for `hook` when it exists and fall
 * back to worker-service.cjs otherwise. The subcommand itself is
 * runHookSubcommand, the same function worker-service.ts runs for `hook`.
 */
import { isHookStdoutClosed } from '../shared/hook-io.js';
import { bypassProxyForLoopback } from '../shared/loopback-proxy-bypass.js';
import { runHookSubcommand } from './run-hook-subcommand.js';
import { logger } from '../utils/logger.js';
import { reportDelivery, runWrappedPanel } from './wrapped-panel.js';
import { reportWrappedCommand } from './wrapped-command.js';
import { runCloudSyncPanel } from './cloud-sync-panel.js';

function dispatch() {
  switch (process.argv[2]) {
    case '--wrapped-panel': return runWrappedPanel(process.argv.slice(3));
    case '--wrapped-check': return reportDelivery(process.argv.slice(3), process.argv[8], process.argv[9]);
    case '--wrapped-command': return reportWrappedCommand(process.argv[3]);
    case '--cloud-sync-panel': return runCloudSyncPanel(process.argv.slice(3));
    default: return runHookSubcommand(process.argv[3], process.argv[4]);
  }
}

bypassProxyForLoopback();
const task = dispatch();
task.catch((error) => {
  if (isHookStdoutClosed(error)) {
    logger.debug('SYSTEM', 'Hook output not delivered: session already closed (EPIPE)');
    process.exit(0);
  }
  logger.error('SYSTEM', 'Fatal error in main', {}, error instanceof Error ? error : undefined);
  process.exit(0);
});
