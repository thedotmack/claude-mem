import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

test('redacts crates.io tokens and NuGet keys', () => {
  const cases: Array<[type: string, secret: string, before: string, after: string]> = [
    ['crates_io_token', 'ci' + 'oA1b2C3d4'.repeat(4).slice(0, 33), '[registry]\ntoken = "', '"\n'],
    ['nuget_key', 'oy' + '2' + 'a1b2c3d4e5f'.repeat(4).slice(0, 43), 'dotnet nuget push app.nupkg --api-key ', ' --source nuget.org'],
  ];
  for (const [type, secret, before, after] of cases) {
    expect(redact(before + secret + after)).toBe(`${before}<redacted type='${type}'/>${after}`);
  }
  for (const text of [
    'cio' + 'n'.repeat(32), 'oy2short',
  ]) expect(redact(text)).toBe(text);
});
