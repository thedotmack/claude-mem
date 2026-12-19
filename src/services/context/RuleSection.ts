/** The saved rules one block offers an agent, before they are fitted to the room there is. */
export interface RuleSectionInput {
  heading: string;
  /** One entry per rule, most important first. A multi-line rule is one entry. */
  lines: string[];
  /** Ends the section when some rules did not fit: where the agent can read the rest. */
  whereToReadTheRest: string;
  /** The person's own cap (CLAUDE_MEM_RULES_STATIC_MAX_CHARS). Absent: only the room limits the section. */
  maxChars?: number;
}

function omittedRulesLine(count: number, whereToReadTheRest: string): string {
  return `- ${count} more saved ${count === 1 ? 'rule' : 'rules'} did not fit here. ${whereToReadTheRest}`;
}

/**
 * The section in at most `roomChars`, whole rules only. A rule that does not
 * fit is counted on the last line, never dropped silently, so a room too small
 * for any rule still yields the heading and that line.
 */
export function fitRuleSection(input: RuleSectionInput, roomChars: number): { text: string; shownLineIndexes: number[] } {
  const { heading, lines, whereToReadTheRest } = input;
  if (lines.length === 0) return { text: '', shownLineIndexes: [] };
  const limit = Math.min(roomChars, input.maxChars ?? Number.POSITIVE_INFINITY);
  const everything = [heading, ...lines].join('\n');
  if (everything.length <= limit) return { text: everything, shownLineIndexes: lines.map((_, index) => index) };

  let used = heading.length + 1 + omittedRulesLine(lines.length, whereToReadTheRest).length;
  const shownLineIndexes: number[] = [];
  lines.forEach((line, index) => {
    if (used + 1 + line.length > limit) return;
    used += 1 + line.length;
    shownLineIndexes.push(index);
  });
  return {
    text: [
      heading,
      ...shownLineIndexes.map(index => lines[index]),
      omittedRulesLine(lines.length - shownLineIndexes.length, whereToReadTheRest),
    ].join('\n'),
    shownLineIndexes,
  };
}
