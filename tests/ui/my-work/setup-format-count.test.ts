import { expect, it } from 'bun:test';
import { formatCount } from '../../../src/ui/my-work/src/setup/format';

for (const [locale, grouped] of [
  ['pt-BR', '1.234'], ['tr', '1.234'], ['ru', '1\u00a0234'], ['fr', '1\u202f234'],
  ['en', '1,234'], ['ja', '1,234'], ['zh-CN', '1,234'], ['ko', '1,234'],
] as const) {
  it('formats setup counts in ' + locale, () => {
    expect(formatCount(0, locale)).toBe('0');
    expect(formatCount(42, locale)).toBe('42');
    expect(formatCount(1234, locale)).toBe(grouped);
    const numbers = new Intl.NumberFormat(locale);
    for (const count of [1000, 1050, 1234, 1500, 2284, 2500]) {
      expect(formatCount(count, locale)).toBe(numbers.format(count));
    }
  });
}
