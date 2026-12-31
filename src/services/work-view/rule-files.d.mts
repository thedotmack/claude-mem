/** null for ordinary conditions, [] for invalid file conditions. */
export function filePatterns(when: string): string[] | null;
export function ruleActionKey(rule: { then: string }): string;
/** A rule's then as it reads after "When …:": lower case first, except a first word such as "PRs", "README.md" or "I". */
export function thenAfterWhen(then: string): string;
