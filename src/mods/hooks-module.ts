/**
 * claude-mem's hooks module: Claude Code loads the bundle of this file
 * (plugin/hooks/hooks-module.js, named by `modules` in plugin/hooks/hooks.json)
 * and calls `register`. Claude Code versions without mods ignore `modules`.
 *
 * A plugin has one hooks module (Claude Code refuses a second path under
 * `modules`), so every claude-mem mod registers its hooks through this file.
 * It also allows one hook per event without a matcher: auto-clear has
 * `session.start` and `turn.complete`, and the session-start card has
 * `classic.SessionStart`, so another mod that needs one of them registers
 * under a matcher, as the card and Endless Mode do.
 *
 * Claude Code reads what a hooks module hooks and calls off its source, so
 * `register` is a function declaration, every hook is `on("<event>", hook)`,
 * and `$` is only ever spelled `$.<namespace>.<method>(…)` with literal names:
 * it is never passed to a helper.
 */
import type { On as AutoClearOn } from './auto-clear/mod-api.js';
import { registerAutoClear } from './auto-clear/register.js';
import type { On as EndlessModeOn } from './endless-mode/mod-api.js';
import { registerEndlessMode } from './endless-mode/register.js';
import type { On as SessionStartCardOn } from './session-start-card/mod-api.js';
import { registerSessionStartCard } from './session-start-card/register.js';

export function register(on: AutoClearOn & SessionStartCardOn & EndlessModeOn): void {
  registerAutoClear(on);
  registerSessionStartCard(on);
  registerEndlessMode(on);
}
