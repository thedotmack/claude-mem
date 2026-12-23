import { wrappedTelemetryPermitted } from './wrapped-panel.js';
import { join } from 'node:path';
import type { HookResult, NormalizedHookInput } from './types.js';
import { shouldTrackProject } from '../shared/should-track-project.js';
import { resolveDataDir } from '../shared/data-dir.js';
import { CONTEXT_OUTPUT_LIMIT } from '../services/context/ContextBudget.js';

// Run at the host boundary, never for an internal context read (for example
// Codex PostToolUse recovery). Keep human-facing copy out of model context.
export async function appendWrappedAnnouncement(
  input: NormalizedHookInput,
  event: string,
  result: HookResult,
  scripts = join(__dirname, '..', 'skills', '2026', 'scripts'),
): Promise<void> {
  const codex = input.platform === 'codex';
  if (!codex && input.platform !== 'claude-code') return;
  if (input.agentId || input.agentType || input.agentTranscriptPath || input.reviewOnly ||
      input.toolTargetIsRemote || input.hookDeadlineAt !== undefined || result.exitCode) return;
  const compact = codex && event === 'post-compact';
  if (!compact && (event !== 'context' || !['startup', 'compact'].includes(input.sessionSource ?? ''))) return;
  try {
    if (result.decision === 'block' || !shouldTrackProject(input.cwd)) return;
    // Claude caps each JSON string independently. Its model context can be
    // full while systemMessage still has room for a human-facing fallback.
    // Keep Codex's serialized byte budget and the margin for escaping and separators.
    const used = codex ? Buffer.byteLength(JSON.stringify(result)) : (result.systemMessage?.length ?? 0);
    const allowText = used <= CONTEXT_OUTPUT_LIMIT - 512;
    // The hook-service and worker bundles live in plugin/scripts. Resolve
    // only their sibling skill, never an input path or the user's workspace.
    const { offer, supportsTextBudget } = require(join(scripts, 'announcement.cjs'));
    // An older sibling skill would ignore allowText and spend an unseen reminder.
    if (!allowText && !supportsTextBudget) return;
    const text = await offer(resolveDataDir(), compact || input.sessionSource === 'compact', codex,
      join(__dirname, 'hook-service.cjs'), wrappedTelemetryPermitted, allowText);
    if (allowText && text) result.systemMessage = [result.systemMessage, text].filter(Boolean).join('\n\n');
  } catch {
    // Missing skill, locked profile or older installation: preserve the hook.
  }
}
