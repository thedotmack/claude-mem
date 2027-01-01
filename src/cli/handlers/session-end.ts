// IO discipline (see src/shared/hook-io.ts): this handler is PURE. It returns a
// HookResult and MUST NOT call process.stderr.write / process.stdout.write /
// console.* / process.exit. logger.* calls are DIAGNOSTIC; thrown errors are
// caught by hookCommand, logged, and answered with a no-op (never exit 2).
import type { EventHandler, NormalizedHookInput, HookResult } from '../types.js';
import { settleHookSpoolNudges, spoolHookEvent } from '../spool-hook-event.js';
import { logger } from '../../utils/logger.js';
import { HOOK_EXIT_CODES } from '../../shared/hook-constants.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { shouldTrackProject } from '../../shared/should-track-project.js';
import { resolveRuntimeContext } from '../../services/hooks/runtime-selector.js';
import { loadFromFileOnce } from '../../shared/hook-settings.js';
import { findLastJsonlEntryBackward } from '../../shared/transcript-parser.js';
import { isPrivateTurn } from '../private-turn.js';
import { summarizeHandler } from './summarize.js';

// Claude Code gives plugin SessionEnd hooks a 1.5-second budget, so this hook
// only spools the request and pokes the worker; it never waits on the worker.
// The one exception is the last turn of `claude -p` (stopWasCutOff).

/**
 * Longer than a Stop hook needs to report, and shorter than the worker usually
 * keeps an idle session, which is where it remembers what Stop reported.
 */
const STOP_REPORTS_WITHIN_MS = 10_000;

/**
 * `claude -p` exits as soon as the reply is printed. Claude Code cancels the
 * background Stop hook then, but lets SessionEnd finish, so SessionEnd does
 * that turn's Stop work. Only a turn that just ended with a reply had a Stop: an
 * API error or --max-turns runs none.
 */
function stopWasCutOff(input: NormalizedHookInput): boolean {
  if (input.platform !== 'claude-code' || process.env.CLAUDE_CODE_ENTRYPOINT !== 'sdk-cli' || !input.transcriptPath) return false;
  const repliedJustNow = findLastJsonlEntryBackward(input.transcriptPath, row => {
    if (row.type !== 'assistant' || row.isSidechain) return undefined;
    return !row.isApiErrorMessage && Date.now() - Date.parse(row.timestamp) < STOP_REPORTS_WITHIN_MS
      && row.message?.content?.at(-1)?.type === 'text';
  });
  // Without an id this reads the newest prompt, the one the reply above answers.
  return repliedJustNow === true && !isPrivateTurn({ ...input, turnId: undefined });
}

export const sessionEndHandler: EventHandler = {
  async execute(input: NormalizedHookInput): Promise<HookResult> {
    const { sessionId } = input;

    if (!sessionId) {
      logger.warn('HOOK', 'session-end: No sessionId provided, skipping');
      return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
    }

    // Session-init never registers an untracked session (observer, plugin cache,
    // excluded project), so its SessionEnd would sit in the spool until it expired.
    if (!shouldTrackProject(input.cwd ?? '')) {
      return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
    }

    const platformSource = normalizePlatformSource(input.platform);
    const runtime = resolveRuntimeContext();
    if (runtime.runtime === 'server' && loadFromFileOnce().CLAUDE_MEM_LOCAL_MIRROR_ENABLED !== 'true') {
      logger.debug('HOOK', 'session-end: Server runtime handling is not implemented, skipping', {
        sessionId,
      });
      return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
    }

    // Keyed on (session, platform) only — the worker uses nothing else — so a
    // SessionEnd re-delivered with another reason still overwrites one entry.
    spoolHookEvent('session_end', { contentSessionId: sessionId, platformSource });

    if (runtime.runtime === 'worker' && stopWasCutOff(input)) {
      await summarizeHandler.execute({ ...input, hookEventName: 'SessionEnd' });
      // Claude Code may be gone by now. Writing this hook's output then ends the process, and would cut the request off.
      await settleHookSpoolNudges();
    }

    logger.debug('HOOK', 'Session-end request spooled, exiting hook');
    return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
  },
};
