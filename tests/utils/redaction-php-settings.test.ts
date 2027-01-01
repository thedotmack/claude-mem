import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true, genericEnabled: true }).redacted;

test('the generic patterns redact PHP and Ruby settings', () => {
  for (const [name, secret, line] of [
    ['generic_password', 'hunter2,secret', (v: string) => `define( 'DB_PASSWORD', '${v}' );`],
    ['generic_password', 'hunter2secret', (v: string) => `    'password'  => '${v}',`],
    ['generic_password', 'hunter2secret', (v: string) => `'password' => env('DB_PASSWORD', '${v}'),`],
    ['generic_password', 'hunter2secret', (v: string) => `connect(:password => "${v}", :port => 3306)`],
    ['generic_token', 'abcd1234efgh', (v: string) => `'client_secret' => '${v}',`],
    ['generic_token', 'abcd1234efgh', (v: string) => `define('STRIPE_API_KEY', "${v}");`],
  ] as const) for (const form of [line, (v: string) => JSON.stringify({ content: `<?php\n${line(v)}\n` })]) {
    expect(redact(form(secret))).toBe(form(`<redacted type='${name}'/>`));
  }
});

test('keeps Laravel validation rules and settings read from the environment', () => {
  for (const text of [
    `'password' => 'required|string|min:8|confirmed',`,
    `'password' => 'required',`,
    `'api_token' => 'nullable|string',`,
    `'password' => env('DB_PASSWORD', ''),`,
    `'password' => Hash::make($request->password),`,
    `define('DB_PASSWORD', getenv('WORDPRESS_DB_PASSWORD'));`,
    `define('WP_CACHE_KEY_SALT', 'example.com');`,
  ]) expect(redact(text)).toBe(text);
});
