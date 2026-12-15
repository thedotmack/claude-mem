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

/** End of a `$(...)` that opens at `start` (just after `$(`), by paren depth. */
function commandSubstitutionEnd(command: string, start: number): number {
  let depth = 1;
  for (let i = start; i < command.length; i++) {
    const char = command[i];
    if (char === '\\') { i++; continue; }
    if (char === '(') depth++;
    else if (char === ')' && --depth === 0) return i;
  }
  return command.length;
}

/**
 * The parts of a shell command the shell runs: quoted text, comments and
 * heredoc bodies become spaces, so `echo "a; gstack-config get x"` or a
 * GStack example written through a heredoc is never read as a command. A
 * `$(...)` or backquoted command inside double quotes still runs, so it stays.
 */
export function shellCodeOnly(command: string): string {
  let out = '';
  const heredocs: { word: string; stripTabs: boolean }[] = [];
  let i = 0;
  const atWordStart = () => i === 0 || /[\s;&|()]/.test(command[i - 1]);
  while (i < command.length) {
    const char = command[i];
    if (char === '\n' && heredocs.length > 0) {
      out += '\n';
      i++;
      // Skip each pending heredoc body, line by line, through its end word.
      for (const { word, stripTabs } of heredocs.splice(0)) {
        while (i < command.length) {
          const lineEnd = command.indexOf('\n', i);
          const end = lineEnd === -1 ? command.length : lineEnd;
          const line = command.slice(i, end);
          i = end + 1;
          out += '\n';
          if ((stripTabs ? line.replace(/^\t+/, '') : line) === word) break;
        }
      }
      continue;
    }
    if (char === '\\') { out += '  '; i += 2; continue; }
    if (char === "'") {
      const end = command.indexOf("'", i + 1);
      const stop = end === -1 ? command.length : end + 1;
      out += command.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
      continue;
    }
    if (char === '"') {
      out += ' ';
      i++;
      while (i < command.length && command[i] !== '"') {
        if (command[i] === '\\') { out += '  '; i += 2; continue; }
        if (command.startsWith('$(', i)) {
          const end = commandSubstitutionEnd(command, i + 2);
          out += '$(' + shellCodeOnly(command.slice(i + 2, end)) + ')';
          i = end + 1;
          continue;
        }
        if (command[i] === '`') {
          const end = command.indexOf('`', i + 1);
          const stop = end === -1 ? command.length : end;
          out += '`' + shellCodeOnly(command.slice(i + 1, stop)) + '`';
          i = stop + 1;
          continue;
        }
        out += command[i] === '\n' ? '\n' : ' ';
        i++;
      }
      out += ' ';
      i++;
      continue;
    }
    if (char === '#' && atWordStart()) {
      const end = command.indexOf('\n', i);
      const stop = end === -1 ? command.length : end;
      out += ' '.repeat(stop - i);
      i = stop;
      continue;
    }
    if (command.startsWith('<<', i) && command[i + 2] !== '<') {
      const match = /^<<(-?)\s*(['"]?)([A-Za-z0-9_.-]+)\2/.exec(command.slice(i));
      if (match) {
        heredocs.push({ word: match[3], stripTabs: match[1] === '-' });
        out += ' '.repeat(match[0].length);
        i += match[0].length;
        continue;
      }
    }
    out += char;
    i++;
  }
  return out;
}

/** Whether a captured tool call is a GStack skill's own preamble command. */
export function isGstackCommand(toolName: string, toolInput: unknown): boolean {
  const command = shellCommandOf(toolName, toolInput);
  return command !== '' && GSTACK_PREAMBLE_COMMAND.test(shellCodeOnly(command));
}

/**
 * Whether a mode already records GStack's strategic layer (`gstack`,
 * `gstack--chill`, `code--gstack`, ...). A session whose global mode is one of
 * these keeps it rather than switching to code--gstack.
 */
export function isGstackModeId(modeId: string | undefined | null): boolean {
  return !!modeId && modeId.split('--').includes('gstack');
}
