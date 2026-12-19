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
