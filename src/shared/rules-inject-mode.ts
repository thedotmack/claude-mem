/**
 * How the rules saved in My Rules reach an agent (CLAUDE_MEM_RULES_INJECT_MODE).
 * `file`, the default, adds nothing to a session: the rules live in MY-RULES.md,
 * which Claude Code loads when the person turned that on. `smart` also sends the
 * standing rules at session start and the matching conditional rules with a
 * prompt. Only the exact word turns it on: a typo must not add context.
 */
export const RULES_INJECT_MODES = ['file', 'smart'] as const;
export type RulesInjectMode = (typeof RULES_INJECT_MODES)[number];

export function parseRulesInjectMode(raw: unknown): RulesInjectMode {
  const value = String(raw ?? '').trim().toLowerCase();
  return RULES_INJECT_MODES.find(mode => mode === value) ?? 'file';
}
