import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

test('redacts Alibaba Cloud and Tencent Cloud access key IDs', () => {
  const cases: Array<[type: string, secret: string, before: string, after: string]> = [
    ['alibaba_access_key', 'LTAI' + 'a1B2c3D4e5F6g7H8i9J0', 'ALIBABA_CLOUD_ACCESS_KEY_ID=', '\n'],
    ['alibaba_access_key', 'LTAI5tA1b2C3d4E5f6G7h8I9j0', '{"accessKeyId": "', '"}'],
    ['tencent_secret_id', 'AKIDz8krbsJ5yKBZQpn74WFkmLPx5', 'TENCENTCLOUD_SECRET_ID=', '\n'],
    ['tencent_secret_id', 'AKID' + 'a1B2'.repeat(10), '{"secretId": "', '"}'],
  ];
  for (const [type, secret, before, after] of cases) {
    expect(redact(before + secret + after)).toBe(`${before}<redacted type='${type}'/>${after}`);
  }
  for (const text of [
    'LTAI5tA1b2C3d4', // 11 trailing characters: below the AccessKey floor
    'AKID' + 'a'.repeat(12), // below the SecretId floor
    'VLTAIN', 'AKIDX',
    'iVBOR/LTAI' + 'a'.repeat(20), // a run inside base64 text
    'iVBOR/AKID' + 'a'.repeat(29),
    'LTAI' + 'a'.repeat(20) + '+Zm9v', // base64 continues after it
  ]) expect(redact(text)).toBe(text);
});
