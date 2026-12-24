import path from 'node:path';

// Match one path segment at a time. No filesystem traversal or user-generated regex.
// '*' and '?' stay inside a segment. Only a whole '**' can span directories.
function segmentMatches(pattern: string, value: string): boolean {
  let i = 0, j = 0, star = -1, retry = 0;
  while (j < value.length) {
    if (pattern[i] === '*') { star = i++; retry = j; }
    else if (pattern[i] === '?' || pattern[i] === value[j]) { i++; j++; }
    else if (star >= 0) { i = star + 1; j = ++retry; }
    else return false;
  }
  return /^\**$/.test(pattern.slice(i));
}

export function matchesRuleFile(pattern: string, file: string): boolean {
  const parts = file.split('/');
  const reachable = new Set([0]);
  for (const piece of pattern.split('/')) {
    if (!reachable.size) return false;
    if (piece === '**') {
      for (let i = Math.min(...reachable); i <= parts.length; i++) reachable.add(i);
    } else {
      const prior = [...reachable];
      reachable.clear();
      for (const i of prior) if (i < parts.length && segmentMatches(piece, parts[i])) reachable.add(i + 1);
    }
  }
  return reachable.has(parts.length);
}

export interface RuleFileContext {
  files?: readonly string[];
  cwd?: string;
  repoRoot?: string;
}

// Keep (chat)/, [id].tsx and [[...slug]]/ inside a bare path. The separator
// or extension distinguishes them from punctuation around links and prose.
// Pair each opening quote with its matching closer so inner quotes/apostrophes
// do not leave a dangling delimiter that swallows subsequent paths.
const quotedPath = /`([^`\n]+)`|"([^"\n]+)"|“([^“”\n]+)”|‘([^‘’\n]+)’|(?<!\p{Script=Latin})'([^'\n]+)'/u;
const quotedPathGlobal = new RegExp(quotedPath.source, 'gu');
const quotedValue = (match: RegExpMatchArray) => match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5];
const pathChar = /[^\s`"'“”‘’<>()[\]{},;，。；、：！？]/u;
const routeName = /[\p{L}\p{M}\p{N}_.-]+/u.source;
const group = String.raw`\(${routeName}\)(?=[/\\])`;
const param = String.raw`\[(?:\[${routeName}\]|${routeName})\](?=[/\\]|\.[\p{L}\p{N}_])`;
const promptTokens = new RegExp(`${quotedPath.source}|(?:${pathChar.source}|${group}|${param})+`, 'gu');

// `**src/a.ts**` and `*src/a.ts*` are Markdown emphasis, and so is one end of a
// bold sentence (`**Change src/a.ts** please`). Other asterisks belong to a glob.
function dropEmphasis(word: string): string {
  const paired = /^(\*+)([^*].*[^*/\\])\1$/u.exec(word);
  const inner = paired && (paired[1].length > 1 || !/^(?:[/\\]|\.[^./\\])/.test(paired[2]))
    ? paired[2]
    : word.replace(/^\*{2,}(?=[^*/\\])/, '').replace(/(?<=[^*/\\])\*{2,}$/, '');
  return inner === word ? word : inner.replace(/[.!?…:]+$/, '');
}

// Tool paths take precedence over stale examples in the prompt. In their
// absence accept quoted paths, inline code, and ordinary path-like words. No
// count or length limit: the worker's JSON body limit bounds the input, and a
// skipped path would silently skip the rules for that file.
export function ruleFiles(prompt: string, options: RuleFileContext): string[] {
  const files = new Set<string>();
  const slash = (value: string) => value.replaceAll('\\', '/');
  const root = slash(options.repoRoot || options.cwd || '');
  const cwd = slash(options.cwd || root);
  const paths = /^[A-Za-z]:\//.test(root) ? path.win32 : path.posix;
  function add(value: string) {
    if (!value) return;
    // A line reference: `:12`, `:12:8`, `:12-20`, or GitHub's `#L12` and `#L12-L20`.
    let file = slash(value.trim()).replace(/(?::\d+(?:[:-]\d+)?|#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?)$/, '');
    if (/^[a-z]+:\/\//i.test(file) || file.includes('\0') || file.startsWith('~/')) return;
    if (root && paths.isAbsolute(root)) {
      file = slash(paths.relative(root, paths.resolve(cwd, file)));
    }
    file = file.replace(/^\.\//, '');
    if (!file || file.includes(':') || file.split('/').some(part => !part || part === '..' || part === '.')) return;
    files.add(file);
  }
  function addQuoted(value: string) {
    add(value);
    if (!/[`"'“‘]/.test(value)) return;
    for (const inner of value.matchAll(quotedPathGlobal)) {
      const nested = quotedValue(inner);
      if (nested) addQuoted(nested);
    }
  }
  if (options.files?.length) {
    for (const file of options.files) add(file);
  } else {
    for (const match of prompt.matchAll(promptTokens)) {
      const quoted = quotedValue(match);
      if (quoted) { addQuoted(quoted); continue; }
      let end = match[0].length;
      while (end > 0 && '.!?…:'.includes(match[0][end - 1])) end--;
      const word = dropEmphasis(match[0].slice(0, end)).replace(/^@/, '');
      if (!/[.\/\\]/.test(word)) continue;
      add(word);
      // e.g. “修改src/ui/card.ts并测试” without spaces around the path.
      const embedded = /^\p{Script=Han}+([\w./\\-]+)\p{Script=Han}*$/u.exec(word)?.[1];
      if (embedded?.includes('.')) add(embedded);
    }
  }
  return [...files];
}
