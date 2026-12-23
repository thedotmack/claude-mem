/** Agents that can run My Work refreshes. Keep the settings UI and validation
 * aligned with the worker's refresh dispatch. */
export const WORK_VIEW_AGENT_OPTIONS = [
  { value: '', label: 'Follow the AI provider' },
  { value: 'claude-code', label: 'Claude Code' },
  { value: 'codex', label: 'Codex' },
  { value: 'gemini', label: 'Gemini CLI' },
  { value: 'opencode', label: 'OpenCode' },
  { value: 'api', label: 'Selected API provider' },
  { value: 'off', label: 'Off' },
  { value: 'all', label: 'Try other agents after a failure (may use another quota)' },
] as const;

export const WORK_VIEW_AGENT_CHOICES = WORK_VIEW_AGENT_OPTIONS.map(option => option.value);
