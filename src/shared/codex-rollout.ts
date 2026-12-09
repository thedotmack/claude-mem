export const CODEX_INJECTED_PREFIXES = ['# AGENTS.md', '<environment_context', '<user_instructions', '<permissions', '<INSTRUCTIONS', '<turn_aborted'];

/** Codex Desktop copies another agent's conversation into a rollout as turns with this id prefix, every record
 * stamped with the import time. Those messages were typed in the other agent, earlier, and its own reader
 * reports them; the turns after the import are the owner's Codex prompts. */
export const CODEX_IMPORTED_TURN_PREFIX = 'external-import-turn-';
