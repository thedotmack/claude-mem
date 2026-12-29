/**
 * A short stand-in for a Bash result that Claude Code saved to a file
 * (CLAUDE_MEM_TOOL_RESULT_PREVIEW_ENABLED). Claude Code itself shows the model
 * the file's path and the first 2 KB, so a failure further down is not seen.
 *
 * Lines are picked by rule first (failures and non-zero exit codes, then check
 * results, then warnings) for half the room, then the last and first line, then
 * whichever lines are worded least like the rest of the log. Every gap is
 * marked with its line numbers, and the top says how many lines, failures and
 * warnings are shown out of how many. No model is called.
 */

/**
 * Size of the whole preview, heading included, in characters. Claude Code shows
 * the first 2,000 characters of a result it saved, plus the path, so at this
 * size the preview never costs the model more than what it replaces.
 */
export const TOOL_RESULT_PREVIEW_CHARACTER_LIMIT = 2_000;

/**
 * The most one line may take; a longer line is cut around what matched. The
 * smallest size tried in scripts/evaluate-tool-result-preview.ts that missed no
 * failure the rules have a word for (200 missed 30 of 150, 300 missed none).
 */
export const TOOL_RESULT_PREVIEW_LINE_CHARACTER_LIMIT = 300;

export interface ToolResultPreviewInput {
  fullOutput: string;
  fullOutputPath: string;
  characterLimit?: number;
  lineCharacterLimit?: number;
}

type LineKind = 'failure' | 'verification' | 'warning';

// SGR colors and the erase-in-line codes that compilers like GCC put beside them.
const ANSI_STYLE_PATTERN = /\x1b\[[0-9;:]*[mK]/g;

// "0 errors", "no failures", "failed: 0" and "exit code 0" report that nothing
// went wrong. They are taken out before the failure and warning patterns run.
const NOTHING_WRONG_PATTERN = /\b(?:0|no|zero|without)\s+(?:\w+\s+)?(?:errors?|failures?|failed|failing|warnings?|problems?|mismatch(?:es)?|timeouts?)\b|\b(?:errors?|failures?|failed|warnings?|mismatch(?:es)?)["']?\s*[:=]\s*(?:0\b(?!\.)|\[\]|null\b|none\b|false\b)|\bexit(?:ed)?\s+(?:with\s+)?(?:code|status)\s*[:=]?\s*0\b/gi;
// The patterns run over lines of any length, so none may rescan one from every
// word: path matches start only at a path's beginning and gaps stop at 200.
// A passing check, or a file path, can have a failure word in its name.
const PASSING_LINE_PATTERN = /^\s*(?:[✓✔√]|(?:PASS(?:ED)?|ok)\b)|(?:\bPASSED|\.\.\. ok)\s*(?:\[\s*\d+%\])?\s*$/;
const FILE_PATH_PATTERN = /(?<![\w.@~\/\\-])(?:[\w.@~-]*[\/\\])+[\w.@~-]*\.\w+/g;
const FAILURE_PATTERN = /(?:\b|_)(?:errors?|fail(?:ed|ure|ures|ing|s)?|fatal|panic(?:ked)?|exceptions?|traceback|segfault|segmentation fault|aborted|timed?\s*out|timeout|mismatch(?:ed|es)?|discrepanc(?:y|ies)|differs?|not equal|not ok|denied|refused|unable to|could not|cannot|can't|no such file|not found|missing|undefined|invalid|unexpected|rejected|conflicts?|violat(?:es|ed|ion)|assert|err!|deadlock|reset by peer|no space left|\w*killed|rollback|corrupt(?:ed)?)(?:\b|_|(?<=!))|\b\w+(?:Error|Exception)\b|\bexpected\b.{0,200}\b(?:got|actual|found|received|but)\b|\bexit(?:ed)?\s+(?:with\s+)?(?:code|status)\s*[:=]?\s*[1-9]\d*\b|[✗✖✘❌]/i;
const WARNING_PATTERN = /\bwarn(?:ings?)?\b|⚠/i;
const VERIFICATION_PATTERN = /\b\d+\s+(?:tests?\s+|checks?\s+)?(?:pass(?:ed|ing)?|failed|failing|skipped|pending|errors?|warnings?)\b|\b(?:tests?|checks?|suites?)\b.{0,200}\b(?:pass(?:ed)?|ok)\b|\bbuild\s+(?:succeeded|successful|completed)\b|\bexit(?:ed)?\s+(?:with\s+)?(?:code|status)\s*[:=]?\s*0\b/i;

interface ClassifiedLine {
  kind: LineKind | null;
  matchIndex: number;
}

function classifyLine(line: string): ClassifiedLine {
  if (PASSING_LINE_PATTERN.test(line)) return { kind: null, matchIndex: 0 };
  // Blanking instead of removing keeps the match position right for the cut.
  const blank = (match: string) => ' '.repeat(match.length);
  const withoutNothingWrong = line.replace(FILE_PATH_PATTERN, blank).replace(NOTHING_WRONG_PATTERN, blank);
  const failure = withoutNothingWrong.search(FAILURE_PATTERN);
  if (failure >= 0) return { kind: 'failure', matchIndex: failure };
  const verification = line.search(VERIFICATION_PATTERN);
  if (verification >= 0) return { kind: 'verification', matchIndex: verification };
  const warning = withoutNothingWrong.search(WARNING_PATTERN);
  if (warning >= 0) return { kind: 'warning', matchIndex: warning };
  return { kind: null, matchIndex: 0 };
}

/** A long line keeps the part around what matched, with the size of each cut. */
function cutLineAroundMatch(line: string, matchIndex: number, lineCharacterLimit: number): string {
  if (line.length <= lineCharacterLimit) return line;
  // The match is in visible text. Count the style codes before it when cutting the original line.
  if (line.includes('\x1b')) {
    for (const code of line.matchAll(ANSI_STYLE_PATTERN)) {
      if (code.index > matchIndex) break;
      matchIndex += code[0].length;
    }
  }
  // A quarter of the window leads up to the match; the message usually follows it.
  let start = Math.max(0, Math.min(matchIndex - Math.floor(lineCharacterLimit / 4), line.length - lineCharacterLimit));
  let end = start + lineCharacterLimit;
  // Never split a surrogate pair.
  if (/[\uDC00-\uDFFF]/.test(line.charAt(start))) start += 1;
  if (/[\uDC00-\uDFFF]/.test(line.charAt(end))) end -= 1;
  const before = start > 0 ? `[${start} characters left out] ` : '';
  const after = end < line.length ? ` [${line.length - end} characters left out]` : '';
  return `${before}${line.slice(start, end)}${after}`;
}

function gapMarker(firstLine: number, lastLine: number): string {
  return firstLine === lastLine ? `[line ${firstLine} left out]` : `[lines ${firstLine}-${lastLine} left out]`;
}

/**
 * The odd one out first. A log can hold hundreds of errors it recovered from
 * and one it did not; the one that matters is the one worded unlike the rest.
 * A line scores the average rarity of its words among the lines given.
 */
function leastRepeatedFirst(indexes: number[], lines: string[]): number[] {
  // Read twice instead of kept: a saved result can hold a million lines.
  const wordsOf = (index: number) => new Set(lines[index].toLowerCase().match(/\p{L}+/gu));
  const lineCountByWord = new Map<string, number>();
  for (const index of indexes) {
    for (const word of wordsOf(index)) lineCountByWord.set(word, (lineCountByWord.get(word) ?? 0) + 1);
  }
  return indexes
    .map(index => {
      const words = wordsOf(index);
      let rarity = 0;
      for (const word of words) rarity += 1 / lineCountByWord.get(word)! / words.size;
      return { index, rarity };
    })
    .sort((left, right) => right.rarity - left.rarity || left.index - right.index)
    .map(({ index }) => index);
}

export function buildToolResultPreview(input: ToolResultPreviewInput): string {
  const characterLimit = input.characterLimit ?? TOOL_RESULT_PREVIEW_CHARACTER_LIMIT;
  const lineCharacterLimit = input.lineCharacterLimit ?? TOOL_RESULT_PREVIEW_LINE_CHARACTER_LIMIT;
  const rawLines = input.fullOutput.split(/\r?\n/);
  if (rawLines.at(-1) === '') rawLines.pop();
  // Match and rank visible words, including words split by a change of color.
  const lines = input.fullOutput.includes('\x1b') ? rawLines.map(line => line.replace(ANSI_STYLE_PATTERN, '')) : rawLines;

  const classified = lines.map(classifyLine);
  const indexesOf = (kind: LineKind) => lines.flatMap((_, index) => (classified[index].kind === kind ? [index] : []));
  const failures = indexesOf('failure');
  const warnings = indexesOf('warning');

  const heading = (shown: number, shownFailures: number, shownWarnings: number) => [
    `[claude-mem preview: ${shown} of ${lines.length} lines of this Bash result, with ${shownFailures} of ${failures.length} lines that read like failures and ${shownWarnings} of ${warnings.length} warnings. Lines were picked by rule, so a problem in other words can be among the ones left out.]`,
    `[Full output, ${Buffer.byteLength(input.fullOutput)} bytes: ${input.fullOutputPath} - read it with offset and limit, or search it.]`,
  ];
  // Room for the heading at its longest and for the one gap there is before any line is taken.
  const longestGapMarker = gapMarker(Math.max(1, lines.length - 1), lines.length).length + 1;
  let room = characterLimit
    - heading(lines.length, failures.length, warnings.length).join('\n').length
    - longestGapMarker;

  const shown = new Map<number, string>();
  // A line next to a shown line, or at either end, closes one side of a gap.
  const isClosed = (index: number) => index < 0 || index >= lines.length || shown.has(index);
  const showWhileRoomIsAbove = (reservedRoom: number, indexes: Iterable<number>) => {
    for (const index of indexes) {
      if (room <= reservedRoom) return;
      if (shown.has(index)) continue;
      const text = cutLineAroundMatch(rawLines[index], classified[index].matchIndex, lineCharacterLimit);
      const addedGaps = 1 - Number(isClosed(index - 1)) - Number(isClosed(index + 1));
      const cost = text.length + 1 + addedGaps * longestGapMarker;
      if (cost > room - reservedRoom) continue;
      shown.set(index, text);
      room -= cost;
    }
  };
  // Test runners and compilers put the marker first: "(fail) ...", "error: ...".
  const opensWithFailure = (index: number) => !/\w/.test(lines[index].slice(0, classified[index].matchIndex));
  const rankedFailures = leastRepeatedFirst(failures, lines);
  const byRule = [
    ...rankedFailures.filter(opensWithFailure),
    ...rankedFailures.filter(index => !opensWithFailure(index)),
    ...indexesOf('verification').reverse(),
    ...leastRepeatedFirst(warnings, lines),
  ];
  // Half is kept back from the rules: hundreds of repeated warnings must not
  // crowd out a problem in words the rules do not know. The evaluation script
  // measures that case.
  showWhileRoomIsAbove(Math.floor(room / 2), byRule);
  showWhileRoomIsAbove(0, [lines.length - 1, 0]);
  showWhileRoomIsAbove(0, leastRepeatedFirst([...lines.keys()], lines));

  const body: string[] = [];
  let nextIndex = 0;
  for (const index of [...shown.keys()].sort((left, right) => left - right)) {
    if (index > nextIndex) body.push(gapMarker(nextIndex + 1, index));
    body.push(shown.get(index)!);
    nextIndex = index + 1;
  }
  if (nextIndex < lines.length) body.push(gapMarker(nextIndex + 1, lines.length));

  const countShown = (indexes: number[]) => indexes.filter(index => shown.has(index)).length;
  return [...heading(shown.size, countShown(failures), countShown(warnings)), ...body].join('\n');
}
