import path from 'node:path';
import { homedir } from 'node:os';
import { parse, quote, type ParsedToken } from 'shell-quote';

export const MCP_FILE_READER = /^mcp__.+__((read|view|cat)(_file|_files)?|read_text_file|read_multiple_files)$/;

/** Split grep/rg arguments once for native memory searches and Codex file context. */
function bashSearchOperands(tokens: string[]): { pattern?: string; files: string[] } {
  // A value belonging to a search option is not the positional pattern.
  // Explicit -e/--regexp patterns also make remaining operands file paths.
  const command = path.basename(tokens[0]);
  const shortValues = command === 'rg' ? 'ABCEMdefgjmrtT' : 'ABCDdefm';
  const shortFlags = command === 'rg' ? 'abcFiIHlLnoNPpqsSUuvwxyz' : 'abcEFGhHiIlLnoPqRrsUvwxyzZ0123456789';
  // BSD grep's optional --context argument uses =NUM; its next token is a pattern.
  const longValues = new Set(['--after-context', '--before-context', '--max-count', '--file', '--regexp',
    ...(command === 'rg' ? ['--context', '--glob', '--iglob', '--type', '--type-not', '--type-add', '--type-clear', '--encoding',
      '--max-depth', '--maxdepth', '--max-columns', '--max-filesize', '--threads', '--sort', '--sortr', '--replace', '--color', '--colors', '--path-separator', '--engine',
      '--regex-size-limit', '--dfa-size-limit', '--ignore-file', '--pre', '--pre-glob', '--context-separator',
      '--field-context-separator', '--field-match-separator', '--hostname-bin', '--hyperlink-format', '--generate']
      : ['--directories', '--devices', '--binary-files', '--include', '--exclude', '--exclude-dir', '--exclude-from', '--label'])]);
  const patterns: string[] = [];
  const positional: string[] = [];
  let ambiguous = false;
  let optionsEnded = false;
  let patternFile = false;
  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (!optionsEnded && token === '--') { optionsEnded = true; continue; }
    if (!optionsEnded && token.startsWith('--')) {
      if (command === 'rg' && ['--column', '--no-column', '--vimgrep'].includes(token)) continue;
      const equals = token.indexOf('=');
      const flag = equals < 0 ? token : token.slice(0, equals);
      // Unknown options can consume a path-shaped value. Avoid guessing.
      if (!longValues.has(flag) && !['--line-number', '--fixed-strings', '--ignore-case', '--hidden', '--no-ignore',
        '--smart-case', '--word-regexp', '--files-with-matches', '--no-heading', '--heading', '--json', '--no-filename',
        '--context', '--with-filename', '--color', '--colour', '--only-matching', '--recursive', '--extended-regexp'].includes(flag)) ambiguous = true;
      if (flag === '--pre' || flag === '--generate') ambiguous = true;
      if (longValues.has(flag)) {
        const value = equals < 0 ? tokens[++i] : token.slice(equals + 1);
        if (flag === '--regexp' && value !== undefined) patterns.push(value);
        if (flag === '--file') patternFile = true;
      }
      continue;
    }
    if (!optionsEnded && token.startsWith('-') && token !== '-') {
      for (let j = 1; j < token.length; j++) {
        // grep -h suppresses filenames, whereas rg -h exits with help.
        // Terminating and unknown options cannot establish a file read.
        if (shortFlags.includes(token[j])) continue;
        if (!shortValues.includes(token[j])) return { files: [] };
        const value = token.slice(j + 1) || tokens[++i];
        if (token[j] === 'e' && value !== undefined) patterns.push(value);
        if (token[j] === 'f') patternFile = true;
        break;
      }
      continue;
    }
    positional.push(token);
  }
  // The supplemental API accepts one query: joining native OR alternatives makes SQLite require all terms.
  // Keep the previous first-pattern query until the API supports alternatives.
  const pattern = patterns.length ? patterns[0] : patternFile ? undefined : positional.shift();
  return { pattern, files: ambiguous ? [] : positional };
}

const READ_COMMANDS = new Set(['cat', 'head', 'tail', 'less', 'more', 'bat', 'view', 'nl', 'tac']);
const FLAGS_WITH_VALUES_BY_COMMAND: Record<string, Set<string>> = {
  head: new Set(['-n', '-c', '--lines', '--bytes']),
  tail: new Set(['-n', '-c', '--lines', '--bytes']),
};
const NO_FLAGS_WITH_VALUES = new Set<string>();

function isOperatorToken(token: ParsedToken): token is { op: string } {
  return typeof token === 'object' && token !== null && 'op' in token;
}

function isGlobToken(token: ParsedToken): token is { op: 'glob'; pattern: string } {
  return isOperatorToken(token) && token.op === 'glob';
}

/** The commands of a line, as word lists, and the operators between them, as strings. */
function splitSegments(tokens: ParsedToken[]): (string[] | string)[] {
  const segments: (string[] | string)[] = [];
  let current: string[] = [];
  let outputTarget = false;

  for (const [index, token] of tokens.entries()) {
    if (outputTarget) {
      // shell-quote emits >| as two operator tokens.
      if (isOperatorToken(token) && token.op === '|') continue;
      outputTarget = false;
      if (typeof token === 'string' || isGlobToken(token)) continue;
    }
    // An unquoted wildcard is an ordinary argument, not a command separator.
    if (isGlobToken(token)) {
      current.push(token.pattern);
      continue;
    }
    if (isOperatorToken(token)) {
      // Output redirections remove an output target from argv; they do not
      // end the command. Read operands can occur on either side of them.
      if (['>', '>>', '>&', '>|'].includes(token.op)) {
        outputTarget = true;
        continue;
      }
      // shell-quote emits &> as two operator tokens.
      const next = tokens[index + 1];
      if (token.op === '&' && next && isOperatorToken(next) && next.op.startsWith('>')) continue;
      if (current.length > 0) segments.push(current);
      current = [];
      segments.push(token.op);
      continue;
    }
    if (typeof token === 'string') {
      current.push(token);
    }
  }

  if (current.length > 0) segments.push(current);
  return segments;
}

// PowerShell aliases Get-Content as `gc`, `type` and `cat`. Elsewhere `type` only
// describes a command and `gc` is not a reader, so the aliases count on Windows alone.
const GET_CONTENT_WIN32 = /^(?:get-content|gc|type)$/i;
const GET_CONTENT_POSIX = /^get-content$/i;
const BACKSLASH_PATH_READER_WIN32 = /\s*(?:get-content|gc|type|cat|head|tail|less|more|bat|view|nl|tac|cd|set-location)\s/iy;
const BACKSLASH_PATH_READER_POSIX = /\s*(?:get-content|set-location)\s/iy;
// `.\d+` and `\\bword` are regexes, so `.\` needs a longer name and `\\` a server and a share.
const WINDOWS_PATH_TOKEN_PREFIX = /^(?:[A-Za-z]:\\|\\\\[^\\\s'"]+\\[^\\\s'"]|~\\|\.\.?\\[\w.-]{2})/;

function startsBackslashPathReader(command: string, index: number, isWindows: boolean): boolean {
  const pattern = isWindows ? BACKSLASH_PATH_READER_WIN32 : BACKSLASH_PATH_READER_POSIX;
  pattern.lastIndex = index;
  return pattern.test(command);
}

function isWindowsPathStart(command: string, index: number): boolean {
  return WINDOWS_PATH_TOKEN_PREFIX.test(command.slice(index));
}

// Handle syntax that depends on quoting and adjacency before shell-quote
// removes that information. Literal argv arrays bypass this step.
function prepareShellCommand(
  command: string,
  homeDirectory: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const isWindows = platform === 'win32';
  // Codex runs PowerShell on Windows, where a quoted '~/x' path still resolves
  // to the home directory, so only POSIX shells keep a quoted or escaped tilde literal.
  const quotedTildeIsLiteral = !isWindows;
  let result = '';
  let quoting: "'" | '"' | undefined;
  let wordStart = true;
  let backslashPaths = startsBackslashPathReader(command, 0, isWindows);
  let windowsPathToken = false;
  for (let index = 0; index < command.length; index++) {
    const char = command[index];
    // On Windows, search/filter commands like `rg`/`grep` can take regexes with
    // backslashes (`\d`, `\b`) alongside Windows paths (`C:\...`, `~\...`, `.\...`).
    // Normalize backslashes for explicit path tokens without touching regex escapes.
    if (isWindows && quoting !== "'" && wordStart && isWindowsPathStart(command, index)) {
      windowsPathToken = true;
    }
    // PowerShell uses backslashes as separators, while shell-quote would
    // consume them as POSIX escapes. Git Bash on Windows still escapes spaces
    // and quotes with one (`cat my\ notes.md`), so those stay escapes.
    if (
      char === '\\'
      && (backslashPaths || (windowsPathToken && quoting !== "'"))
      && !/[\s'"]/.test(command[index + 1] ?? '')
    ) {
      result += '/';
      wordStart = false;
      continue;
    }
    // Each command decides for itself; the & in `2>&1` does not start one.
    if (!quoting && /[|&;(]/.test(char) && command[index - 1] !== '>') {
      backslashPaths = startsBackslashPathReader(command, index + 1, isWindows);
      windowsPathToken = false;
    }
    if (char === '\\' && quoting !== "'") {
      if (command[index + 1] === '\n') { index++; continue; }
      result += char + (command[++index] ?? '');
      wordStart = false;
      continue;
    }
    if (char === "'" || char === '"') {
      if (quoting === char) {
        quoting = undefined;
        windowsPathToken = false;
      } else if (quoting === undefined) {
        quoting = char;
        if (isWindows && char === '"' && wordStart && isWindowsPathStart(command, index + 1)) {
          windowsPathToken = true;
        }
      }
      result += char;
      wordStart = false;
      continue;
    }
    // shell-quote flattens unquoted newlines, potentially attributing a
    // later command's arguments to this reader. Decline ambiguous scripts.
    if (!quoting && char === '\n') return '';
    if (!quoting && wordStart && /[0-9]/.test(char)) {
      // `2>log` and `2>&1` have no numeric operand. `2 >log`, `"2">log`
      // and `file2>log` do. Leave the redirect itself for splitSegments.
      let end = index + 1;
      while (end < command.length && /[0-9]/.test(command[end])) end++;
      if (command[end] === '>' || command[end] === '<') {
        index = end - 1;
        continue;
      }
    }
    if (quotedTildeIsLiteral && !quoting && wordStart && char === '~') {
      // Line continuations disappear before the shell identifies a tilde
      // prefix. Look at the next logical character without altering quoted text.
      let next = index + 1;
      while (command[next] === '\\' && command[next + 1] === '\n') next += 2;
      if (next === command.length || /[\s/|&;()<>]/.test(command[next])) {
        result += quote([homeDirectory]);
        wordStart = false;
        continue;
      }
    }
    result += char;
    const endedWord = !quoting && /[\s|&;()<>]/.test(char);
    if (endedWord) windowsPathToken = false;
    wordStart = endedWord;
  }
  return result;
}

function normalizeCommand(
  command: unknown,
  homeDirectory: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (typeof command === 'string') {
    return prepareShellCommand(command, homeDirectory, platform);
  }
  if (Array.isArray(command)) {
    const parts = command.filter((part): part is string => typeof part === 'string');
    return parts.length > 0 ? quote(parts) : null;
  }
  return null;
}

function flagsWithValues(command: string): Set<string> {
  return FLAGS_WITH_VALUES_BY_COMMAND[command] ?? NO_FLAGS_WITH_VALUES;
}

function isPlusOption(command: string, token: string): boolean {
  if (!token.startsWith('+')) return false;
  // Pagers accept +commands. Only legacy offsets like +2 or +2lf have
  // that meaning for tail, so tail +page.svelte still reads the file.
  if (command === 'tail') return /^\+\d*[bcl]?[fFr]?$/.test(token);
  return command === 'less' || command === 'more' || command === 'view';
}

// A shell expands `~/` before `cat` sees it, so a command that reads
// `~/notes/x.md` reads a file under the home directory. Resolving the literal
// token against cwd would point at `<cwd>/~/notes/x.md`, which never exists.
export function expandHomeDirectory(
  candidate: string,
  homeDirectory: string = homedir(),
  platform: NodeJS.Platform = process.platform,
): string {
  if (candidate === '~') return homeDirectory;
  if (candidate.startsWith('~/') || (platform === 'win32' && candidate.startsWith('~\\'))) {
    return path.join(homeDirectory, candidate.slice(2));
  }
  return candidate;
}

/** Where `cd` leads from a folder of the same line: '' is the one the line starts in, undefined one that only the shell knows. */
function changeDirectory(
  from: string | undefined,
  args: string[],
  homeDirectory: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const operands = [...args];
  while (/^-[LPe@]+$/.test(operands[0] ?? '')) operands.shift();
  if (operands[0] === '--') operands.shift();
  const target = operands.length === 0 ? homeDirectory : operands[0];
  // An unset variable parses as ''. `cd -`, a substitution and a wildcard cannot be resolved here either.
  if (operands.length > 1 || !target || target === '-' || /[$`*?]/.test(target)) return undefined;
  const directory = platform !== 'win32' ? target : expandHomeDirectory(target, homeDirectory, platform);
  if (path.isAbsolute(directory)) return directory;
  // The shell looks for a plain name in CDPATH first.
  if (from === undefined || (process.env.CDPATH && !/^\.{1,2}(?:\/|$)/.test(directory))) return undefined;
  return path.join(from, directory);
}

// Only a single filesystem path is predictable. Stack names and other
// provider-specific parameters leave the working folder unknown, and so does
// a wildcard (`*`, `?`, `[ab]`) that PowerShell expands unless -LiteralPath is used.
function setLocation(
  from: string | undefined,
  args: string[],
  homeDirectory: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const literal = /^-literalpath$/i.test(args[0] ?? '');
  if (literal || /^-path$/i.test(args[0] ?? '')) args = args.slice(1);
  if (args.length !== 1 || args[0].startsWith('-') || args[0] === '+') return undefined;
  if (!literal && /[*?[]/.test(args[0])) return undefined;
  return changeDirectory(from, [expandHomeDirectory(args[0], homeDirectory, platform)], homeDirectory, platform);
}

/** Words that can stand before a `cd`. Whether that one runs, or how often, is up to the shell. */
const BEFORE_COMMAND = /^(?:if|elif|then|else|while|until|do|time|command|builtin|[!{])$/;

/** Each command of a line with the folder it runs in: '' is the one the line starts in, undefined one that only the shell knows. */
function* commandsWithFolders(
  segments: (string[] | string)[],
  homeDirectory: string,
  platform: NodeJS.Platform = process.platform,
): Generator<[string[], string | undefined]> {
  // The commands joined by && and || form a list. It starts in one folder and leaves the shell in another.
  const newList = (folder: string | undefined) => ({ folder, start: folder, end: folder, onlyCd: true, branched: false });
  let list = newList('');
  const outer: (typeof list)[] = [];
  for (const [index, segment] of segments.entries()) {
    if (typeof segment === 'string') {
      // A `cd` in a subshell or in the background ends with it.
      if (segment.endsWith('(')) { outer.push(list); list = newList(list.folder); }
      else if (segment === ')') list = { ...(outer.pop() ?? list), onlyCd: false };
      else if (segment === '&') list = newList(list.start);
      else if (segment.startsWith(';')) list = newList(list.end);
      // What follows runs because something before it failed, perhaps the `cd`.
      else if (segment === '||') list = { ...list, folder: list.folder === list.start ? list.folder : undefined, onlyCd: false, branched: true };
      continue;
    }
    const command = segment.find(word => !BEFORE_COMMAND.test(word)) ?? '';
    if (!/^(?:cd|pushd|popd)$/.test(command) && !/^set-location$/i.test(command)) {
      yield [segment, list.folder];
      list.onlyCd = false;
      continue;
    }
    // So does one in a pipeline.
    if ([segments[index - 1], segments[index + 1]].some(operator => operator === '|' || operator === '|&')) continue;
    if (list.branched) list.folder = undefined;
    else if (/^set-location$/i.test(segment[0])) list.folder = setLocation(list.folder, segment.slice(1), homeDirectory, platform);
    else if (segment[0] === 'cd') list.folder = changeDirectory(list.folder, segment.slice(1), homeDirectory, platform);
    else list.folder = undefined;
    // After `make && cd api;` the shell is in api only if make worked.
    list.end = list.onlyCd ? list.folder : undefined;
  }
}

/** Only accept sed print scripts and a single PowerShell path. In particular
 * sed -i, w/e scripts, and PowerShell output parameters are never readers. */
function readOperands(command: string, args: string[], platform: NodeJS.Platform = process.platform): string[] {
  if (command === 'sed') {
    if (args.shift() !== '-n') return [];
    if (args[0] === '-e') args.shift();
    if (!/^(?:\d+|\$|\/[^/]+\/)?(?:,(?:\d+|\$|\/[^/]+\/))?p$/.test(args.shift() ?? '')) return [];
    if (args[0] === '--') return args.slice(1);
    return args.some(arg => arg.startsWith('-')) ? [] : args;
  }
  const getContent = platform === 'win32' ? GET_CONTENT_WIN32 : GET_CONTENT_POSIX;
  if (!getContent.test(command)) return [];
  const files: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const token = args[index];
    if (/^-(raw|path|literalpath)$/i.test(token)) continue;
    if (/^-(totalcount|head|tail|encoding|readcount)$/i.test(token)) { index++; continue; }
    if (token.startsWith('-')) return [];
    files.push(token);
  }
  return files.length === 1 ? files : [];
}

/** Keep the pattern with its own command. Only these positional operands may
 * drive either a native memory search or a local file-history probe. */
export function shellReads(
  raw: unknown,
  homeDirectory = homedir(),
  platform: NodeJS.Platform = process.platform,
): { files: string[]; pattern?: string }[] {
  const command = normalizeCommand(raw, homeDirectory, platform);
  if (!command) return [];
  let tokens: ParsedToken[];
  try {
    tokens = parse(command, process.env);
  } catch {
    // An unsupported substitution must never block the hook (#3688).
    return [];
  }
  const quotedTildeIsLiteral = platform !== 'win32';
  const reads: { files: string[]; pattern?: string }[] = [];
  for (const [segment, folder] of commandsWithFolders(splitSegments(tokens), homeDirectory, platform)) {
    const name = path.basename(segment[0]);
    const args = segment.slice(1);
    let files: string[] = [];
    let pattern: string | undefined;
    if (name === 'rg' || name === 'grep') {
      ({ files, pattern } = bashSearchOperands(segment));
    } else if (READ_COMMANDS.has(name)) {
      let optionsEnded = false;
      for (let index = 0; index < args.length; index++) {
        const token = args[index];
        if (!optionsEnded && token === '--') { optionsEnded = true; continue; }
        if (!optionsEnded && (token === '--help' || token === '--version')) { files = []; break; }
        if (!optionsEnded && (token.startsWith('-') || isPlusOption(name, token))) {
          if (flagsWithValues(name).has(token)) index++;
          continue;
        }
        files.push(token);
      }
    } else {
      files = readOperands(name, args, platform);
    }
    files = files.filter(file => file && file !== '-').map(file => quotedTildeIsLiteral
      ? (file.startsWith(homeDirectory) ? path.normalize(file) : file)
      : expandHomeDirectory(file, homeDirectory, platform));
    // `cd api && cat package.json` reads api/package.json, not the package.json next to api.
    if (folder !== '') files = files.flatMap(file => {
      // Use the same Windows separators as paths joined to a known folder.
      if (path.isAbsolute(file)) return platform === 'win32' ? path.normalize(file) : file;
      return folder === undefined ? [] : path.join(folder, file);
    });
    if (files.length) reads.push({ files, pattern });
  }
  return reads;
}
