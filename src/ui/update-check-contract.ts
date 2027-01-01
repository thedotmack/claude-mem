/**
 * Shared contract for on-demand update checks and feedback links across the
 * classic viewer, the Antigravity MCP App memory board, and the worker/server
 * `/api/version/check` endpoint.
 */
export const UPDATE_CHECK_STATUSES = ['up-to-date', 'update-available'] as const;
export type UpdateCheckStatus = (typeof UPDATE_CHECK_STATUSES)[number];

/** Plain GitHub template chooser link with no tracking parameters (AGENTS.md). */
export const CLAUDE_MEM_FEEDBACK_URL = 'https://github.com/thedotmack/claude-mem/issues/new/choose';
export const CLAUDE_MEM_RELEASES_URL = 'https://github.com/thedotmack/claude-mem/releases';
export const CLAUDE_MEM_UPDATE_COMMAND = 'npx claude-mem update';

const EXACT_RELEASE_PATTERN = /^\d+\.\d+\.\d+$/;

export function claudeMemReleaseUrl(version: string): string {
  return EXACT_RELEASE_PATTERN.test(version)
    ? `${CLAUDE_MEM_RELEASES_URL}/tag/v${version}`
    : CLAUDE_MEM_RELEASES_URL;
}

export interface UpdateCheckResult {
  status: UpdateCheckStatus;
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  checkedAt: string;
  releaseUrl: string;
  updateCommand: string;
}
