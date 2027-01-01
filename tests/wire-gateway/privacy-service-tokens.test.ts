import { expect, it } from 'bun:test';
import { scrubSecretsToKindMarkers } from '../../src/utils/redaction.js';

it.each([
  ['Notion', 'nt' + 'n_' + '1'.repeat(11) + 'a'.repeat(35)],
  ['Linear', 'lin' + '_api_' + 'a1'.repeat(20)],
  ['Docker', 'dckr' + '_pat_' + 'a1b'.repeat(9)],
  ['Vault', 'hv' + 's.' + 'a1b2'.repeat(24)],
  ['Google OAuth', 'GOC' + 'SPX-' + 'a1b2'.repeat(7)],
  ['Stripe webhook', 'wh' + 'sec_' + 'a1b2'.repeat(8)],
  ['Shopify', 'shp' + 'at_' + 'a1b2'.repeat(8)],
  ['Databricks', 'da' + 'pi' + 'a1b2'.repeat(8)],
  ['Google AQ.Ab', 'AQ.' + 'Ab8RN6L_' + 'a1b2c3d4e5'.repeat(4)],
  ['GitHub ghs_ dotted', 'ghs_' + 'abc123.def456-ghi789_' + '0123456789abcdefghijk'],
  ['xAI underscored', 'xai-' + 'a1b2c3d4e5_'.repeat(7) + '123'],
])('scrubs a %s key that has no secret name beside it', (_service, key) => {
  expect(scrubSecretsToKindMarkers(`cli login ${key} --quiet`)).toBe('cli login [REDACTED:API_KEY] --quiet');
});

it('scrubs core keys immediately after JSON-escaped whitespace (\\n, \\r, \\t)', () => {
  const cases: Array<[string, string]> = [
    ['gh' + 'p_' + 'a1'.repeat(18), 'API_KEY'],
    ['sk-' + '1234567890abcdefghijklmnop', 'API_KEY'],
    ['AI' + 'zaSyDaGmWKa4JsXZ-HjGw7ISLn_3namBGewQe', 'API_KEY'],
    ['AQ.' + 'Ab8RN6L_' + 'a1b2c3d4e5'.repeat(4), 'API_KEY'],
    ['AK' + 'IAIOSFODNN7EXAMPLE', 'API_KEY'],
    ['ey' + 'JhbGciOiJIUzI1NiJ9.ey' + 'JzdWIiOiIxMjM0NTY3ODkwIn0.' + 'a1b2'.repeat(10), 'TOKEN'],
  ];
  for (const [secret, kind] of cases) {
    for (const sep of ['\\n', '\\r', '\\t']) {
      expect(scrubSecretsToKindMarkers(`{"out":"ok${sep}${secret}"}`)).toBe(`{"out":"ok${sep}[REDACTED:${kind}]"}`);
    }
    // A real identifier letter right before the key still prevents false positives.
    const joined = `x${secret}`;
    expect(scrubSecretsToKindMarkers(joined)).toBe(joined);
  }
});

it('keeps the kind of a JWT and ordinary text', () => {
  const jwt = 'ey' + 'JhbGciOiJIUzI1NiJ9.ey' + 'JzdWIiOiIxMjM0NTY3ODkwIn0.' + 'a1b2'.repeat(10);
  expect(scrubSecretsToKindMarkers(`login ${jwt} now`)).toBe('login [REDACTED:TOKEN] now');
  for (const text of ['ntn_page_id and lin_api_url', 'cookie: theme=dark', 'git show 0a1b2c3d4e5f60718293a4b5c6d7e8f901234567']) {
    expect(scrubSecretsToKindMarkers(text)).toBe(text);
  }
});
