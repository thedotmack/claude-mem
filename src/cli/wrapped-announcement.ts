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
    // Reserve 512 bytes for the longest UTF-8 invitation, JSON escaping and separators.
    if (result.decision === 'block' || !shouldTrackProject(input.cwd) ||
        Buffer.byteLength(JSON.stringify(result)) > CONTEXT_OUTPUT_LIMIT - 512) return;
    // The hook-service and worker bundles live in plugin/scripts. Resolve
    // only their sibling skill, never an input path or the user's workspace.
    const { offer } = require(join(scripts, 'announcement.cjs'));
    const text = await offer(resolveDataDir(), compact || input.sessionSource === 'compact', codex,
      join(__dirname, 'hook-service.cjs'), wrappedTelemetryPermitted);
    if (text) result.systemMessage = [result.systemMessage, text].filter(Boolean).join('\n\n');
  } catch {
    // Missing skill, locked profile or older installation: preserve the hook.
  }
}
