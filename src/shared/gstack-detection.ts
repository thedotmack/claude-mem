import { shellCommandOf } from './shell-command-skip.js';

/** The mode a session switches to once it runs GStack. */
export const GSTACK_MODE_ID = 'code--gstack';

/**
 * Commands every GStack skill runs in its preamble (garrytan/gstack): the
 * update check and the config read, run as commands, by path or bare name:
 *   _UPD=$(~/.claude/skills/gstack/bin/gstack-update-check 2>/dev/null || true)
 *   ~/.claude/skills/gstack/bin/gstack-config get proactive
 * Only a command position counts, so `grep -rn gstack-config src` or
 * `cat docs/gstack-config.md` never switch a session.
 */
const GSTACK_PREAMBLE_COMMAND = /(?:^|[;&|({`\n]|\$\()\s*(?:[^\s;&|(){}`'"<>=]*\/)?gstack-(?:update-check|config)(?=$|[\s;&|)}`])/;

/** Whether a captured tool call is a GStack skill's own preamble command. */
export function isGstackCommand(toolName: string, toolInput: unknown): boolean {
  const command = shellCommandOf(toolName, toolInput);
  return command !== '' && GSTACK_PREAMBLE_COMMAND.test(command);
}

/**
 * Whether a mode already records GStack's strategic layer (`gstack`,
 * `gstack--chill`, `code--gstack`, ...). A session whose global mode is one of
 * these keeps it rather than switching to code--gstack.
 */
export function isGstackModeId(modeId: string | undefined | null): boolean {
  return !!modeId && modeId.split('--').includes('gstack');
}
