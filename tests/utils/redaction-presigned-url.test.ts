import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;
const sig = 'a1b2'.repeat(16);

test('redacts the signature of a presigned S3 URL and keeps the rest', () => {
  const url = `https://bucket.s3.us-east-1.amazonaws.com/report.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=${sig}&X-Amz-Expires=900`;
  expect(redact(url)).toBe(
    `https://bucket.s3.us-east-1.amazonaws.com/report.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=<redacted type='presigned_url_signature'/>&X-Amz-Expires=900`,
  );
});

test('redacts the signature of a presigned GCS URL', () => {
  const url = `https://storage.googleapis.com/bucket/file.png?X-Goog-Expires=900&X-Goog-Signature=${sig.toUpperCase()}`;
  expect(redact(url)).toBe(
    `https://storage.googleapis.com/bucket/file.png?X-Goog-Expires=900&X-Goog-Signature=<redacted type='presigned_url_signature'/>`,
  );
});

test('leaves non-signature hex and short values alone', () => {
  for (const text of [
    `https://example.com/?hash=${sig}`, // a plain checksum parameter
    `https://example.com/?X-Amz-Signature=${sig.slice(0, 40)}`, // not a 64-hex signature
  ]) expect(redact(text)).toBe(text);
});
