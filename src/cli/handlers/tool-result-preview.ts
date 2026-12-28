import type { EventHandler, HookResult, NormalizedHookInput } from '../types.js';
import { HOOK_EXIT_CODES } from '../../shared/hook-constants.js';
import { loadFromFileOnce } from '../../shared/hook-settings.js';
import { isObserverCaptureEnabled } from '../../shared/observer-capture.js';
import { shouldTrackProject } from '../../shared/should-track-project.js';
import { shouldSkipAgentObservation } from '../../shared/should-skip-agent-observation.js';
import { isToolSkipped } from '../../shared/is-tool-skipped.js';
import { isShellCommandSkipped } from '../../shared/shell-command-skip.js';
import { isToolResultPreviewEnabled } from '../../shared/tool-result-preview-hook-selection.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';
import { buildToolResultPreview } from '../tool-result-preview.js';
import { readWholePersistedOutput } from '../adapters/claude-code-persisted-output.js';

/** Claude Code shows the model its own version of the result. */
const LEAVE_RESULT_ALONE: HookResult = { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };

/**
 * Opt-in: replaces what the model sees of a Bash result that Claude Code saved
 * to a file. Only those, because only they can be read back in full: the
 * stored tool row is cut on the way out and may never have been written.
 */
export const toolResultPreviewHandler: EventHandler = {
  async execute(input: NormalizedHookInput): Promise<HookResult> {
    if (input.platform !== 'claude-code' || input.toolName !== 'Bash') return LEAVE_RESULT_ALONE;

    const settings = loadFromFileOnce();
    if (!isToolResultPreviewEnabled(settings.CLAUDE_MEM_TOOL_RESULT_PREVIEW_ENABLED)) return LEAVE_RESULT_ALONE;
    if (!isObserverCaptureEnabled(settings)) return LEAVE_RESULT_ALONE;
    if (!input.cwd || !shouldTrackProject(input.cwd)) return LEAVE_RESULT_ALONE;
    if (shouldSkipAgentObservation(input.agentId, input.agentType, settings).skip) return LEAVE_RESULT_ALONE;
    if (isToolSkipped(input.toolName, settings.CLAUDE_MEM_SKIP_TOOLS, input.nativeToolName)) return LEAVE_RESULT_ALONE;
    if (isShellCommandSkipped(input.toolName, input.toolInput, settings)) return LEAVE_RESULT_ALONE;

    const saved = readWholePersistedOutput(input.toolResponse);
    if (!saved) return LEAVE_RESULT_ALONE;
    // A result with private or redacted text is not rewritten at all, so no
    // line count or gap has to explain what was taken out.
    if (stripMemoryTags(saved.text) !== saved.text.trim()) return LEAVE_RESULT_ALONE;

    const preview = buildToolResultPreview({ fullOutput: saved.text, fullOutputPath: saved.path });
    // With these two fields left in, Claude Code treats the preview as a saved
    // result and cuts it to its own first 2,000 characters. stderr stays as it is.
    const { persistedOutputPath, persistedOutputSize, ...response } = input.toolResponse as Record<string, unknown>;
    return {
      continue: true,
      suppressOutput: true,
      hookSpecificOutput: {
        hookEventName: 'PostToolUse',
        updatedToolOutput: { ...response, stdout: preview },
      },
    };
  },
};
