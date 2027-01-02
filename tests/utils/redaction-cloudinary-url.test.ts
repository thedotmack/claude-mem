import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

test('redacts the key and secret inside CLOUDINARY_URL credentials', () => {
  const creds = 'cloudinary://' + '123456789012345' + ':' + 'aB3dEf7h9Jk2Lm4n6Pq8Rs' + '@demo_cloud';
  for (const [before, after] of [
    ['CLOUDINARY_URL=', '\n'],
    ['export ', ' && npm start\n'],
    ['"CLOUDINARY_URL":"', '"}'],
    ['url: ', ',\n'],
  ] as const) {
    expect(redact(before + creds + after)).toBe(`${before}<redacted type='cloudinary_url'/>demo_cloud${after}`);
  }
  for (const text of [
    'cloudinary://demo_cloud', // keyless media URL
    'cloudinary://123456789012345@demo_cloud', // key without a secret
    'see https://cloudinary.com/documentation for setup',
  ]) {
    expect(redact(text)).toBe(text);
  }
  // A short secret does not match this pattern, but the generic URL
  // credentials pattern still redacts the password, which is fine.
  expect(redact('cloudinary://12:short@demo_cloud'))
    .toBe("cloudinary://12:<redacted type='url_credentials'/>@demo_cloud");
});
