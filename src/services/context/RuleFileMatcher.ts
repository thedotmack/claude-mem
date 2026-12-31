import path from 'node:path';
import { UNSEGMENTED_SCRIPT } from '../../shared/search-terms.js';

// Match one path segment at a time. No filesystem traversal or user-generated regex.
// '*' and '?' stay inside a segment. Only a whole '**' can span directories.
function segmentMatches(pattern: string, value: string): boolean {
  // Both '?' and the next match attempt after '*' advance by one Unicode code point.
  const nextCharacter = (index: number) => index + (value.codePointAt(index)! > 0xffff ? 2 : 1);
  let i = 0, j = 0, star = -1, retry = 0;
  while (j < value.length) {
    if (pattern[i] === '*') { star = i++; retry = j; }
    else if (pattern[i] === '?') { i++; j = nextCharacter(j); }
    else if (pattern[i] === value[j]) { i++; j++; }
    else if (star >= 0) { i = star + 1; retry = nextCharacter(retry); j = retry; }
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
// Next.js prefixes the intercepted segment itself, as in (.)photo/ or (..)(..)[id]/.
const interception = String.raw`(?<=^|[\s/\\])(?:\(\.{1,3}\)|\(\.\.\)\(\.\.\))(?=${routeName}[/\\]|${param})`;
// Scripts written without spaces, and Korean particles, run straight on from a path: `src/a.tsとsrc/b.tsを`.
// A run right after a slash starts a real name (`src/ui/日本card.tsx`), so a path is never split there.
const unspacedRun = new RegExp(`(?<![/\\\\]|${UNSEGMENTED_SCRIPT.source})${UNSEGMENTED_SCRIPT.source}+`, 'u');
const unspacedTail = new RegExp(`(?<=\\w)${UNSEGMENTED_SCRIPT.source}+$`, 'u');
const promptTokens = new RegExp(`${quotedPath.source}|(?:${pathChar.source}|${group}|${param}|${interception})+`, 'gu');

// Match the innermost pair, e.g. 『Cannot find 「docs/my guide.md」』.
// Punctuation in a filename (概要（旧）.tsx) is not a wrapper around the path.
const cjkPairs = ['「」', '『』', '｢｣', '（）', '［］', '【】'];
const paired = cjkPairs.map(([open, close]) => `${open}[^${cjkPairs.join('')}\\n]+${close}`).join('|');
const cjkBrackets = new RegExp(String.raw`(?<![/\\])(?:${paired})(?![/\\]|\.[\p{L}\p{N}_])`, 'gu');
const maybeProse = /^[^/\\]*\s|\.[\p{L}\p{N}_]+(?::[\d:-]+)?[\s,，、;；]/u;

function quoteBracketedPaths(prompt: string): string {
  return prompt.replace(cjkBrackets, (pair) => {
    const value = pair.slice(1, -1).trim();
    // Leave whole sentences for the ordinary word scan.
    if (!/^\S*[/\\]|\.[^./\\\s]+$/.test(value)) return pair;
    // A word before the path (（see src/a.ts）) or a second path (（src/a.ts, docs/b.md）)
    // may be prose, so scan the words as well as the whole value.
    return maybeProse.test(value) ? `“${value}” ${value} ` : `“${value}”`;
  });
}

// Blank out Markdown emphasis: `**src/a.ts**`, `*Change src/a.ts* please`. As in
// Markdown, an opening run of asterisks pairs with an equal closing run in the
// same paragraph. Any other asterisk belongs to a glob such as `src/ui/card*`.
function dropEmphasis(prompt: string): string {
  const opened = new Map<number, number>();
  const chars = prompt.split('');
  for (const { 0: run, index } of prompt.matchAll(/\n[ \t\r]*(?=\n)|\*+/g)) {
    if (run[0] === '\n') { opened.clear(); continue; }
    const size = run.length;
    const before = prompt[index - 1] ?? ' ';
    const after = prompt.slice(index + size, index + size + 2);
    const start = opened.get(size);
    if (start !== undefined && /[^\s/\\]/.test(before) && !/^(?:[\p{L}\p{N}_/\\]|\.\S)/u.test(after)) {
      chars.fill(' ', start, start + size).fill(' ', index, index + size);
      opened.delete(size);
    } else if (/[\s([{>]/.test(before) && /^\S/.test(after) && !(size === 1 && /^(?:[/\\]|\.[^./\\])/.test(after))) {
      opened.set(size, index);
    }
  }
  return chars.join('');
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
    for (const match of quoteBracketedPaths(dropEmphasis(prompt)).matchAll(promptTokens)) {
      const quoted = quotedValue(match);
      if (quoted) { addQuoted(quoted); continue; }
      let end = match[0].length;
      while (end > 0 && '.!?…:'.includes(match[0][end - 1])) end--;
      const word = match[0].slice(match[0].startsWith('@') ? 1 : 0, end);
      if (!/[.\/\\]/.test(word)) continue;
      add(word);
      // e.g. “修改src/ui/card.ts并测试” without spaces around the path.
      const embedded = /^\p{Script=Han}+([\w./\\-]+)\p{Script=Han}*$/u.exec(word)?.[1];
      if (embedded?.includes('.')) add(embedded);
      if (!UNSEGMENTED_SCRIPT.test(word)) continue;
      add(word.replace(unspacedTail, ''));
      // A piece that starts with an extension is the end of a name such as `カード.ts`.
      for (const piece of word.split(unspacedRun)) if (/^(?!\.\w).*[^/\\]\.\w/.test(piece)) add(piece);
    }
  }
  return [...files];
}
