// "files:" is reserved. A malformed file condition must never become a keyword
// match or a standing instruction. Patterns are relative to the checkout.
// My Rules keeps a condition to 300 characters (WorkViewRoutes ruleBody), so no pattern is
// longer than that, and 12 paths of about 25 characters fill one.
export function filePatterns(when) {
  const match = /^files\s*[:：](.*)$/is.exec(when.trim());
  if (!match) return null;
  const patterns = match[1].split(/[,，]/).map(part => part.trim().replaceAll('\\', '/').replace(/^\.\//, ''));
  if (patterns.length > 12 || patterns.some(pattern =>
    !pattern || pattern.length > 300 || /[:\r\n\0\[\]{}]/.test(pattern) ||
    pattern.split('/').some(part => !part || part === '.' || part === '..' || (part.includes('**') && part !== '**'))
  )) return [];
  return [...new Set(patterns)].sort();
}

// Only typography-level duplicates can disappear without a review. A new
// clause may carry a distinct instruction even when similarity is near 1.
export function ruleActionKey(rule) {
  return rule.then.trim().replace(/\s+/g, ' ').replace(/[。.]$/, '');
}

/**
 * A rule's then after "When …:", where it carries on the sentence and so starts lower case. A first word that is not
 * just a capitalised word stays as the owner wrote it: "I", or one with a capital or a digit further in (PRs,
 * TypeScript, README.md, S3). Lowering those makes another name: "pRs", "rEADME.md".
 */
export function thenAfterWhen(then) {
  const [firstWord = ''] = /^\S+/.exec(then) ?? [];
  if (/^.\S*[\p{Lu}\d]/u.test(firstWord) || /^I(?:['’]|$)/.test(firstWord)) return then;
  return then.charAt(0).toLowerCase() + then.slice(1);
}
