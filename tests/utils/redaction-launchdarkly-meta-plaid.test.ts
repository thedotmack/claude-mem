import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;
const UUID = '1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b';

test('redacts LaunchDarkly, Meta, Plaid, Octopus Deploy, Segment and Kong credentials', () => {
  const cases: Array<[type: string, secret: string, before: string, after: string]> = [
    ['launchdarkly_key', 'sd' + 'k-' + UUID, 'LAUNCHDARKLY_SDK_KEY=', '\n'],
    ['launchdarkly_key', 'ap' + 'i-' + UUID, '{"stdout":"PORT=1\\n', '\\n"}'],
    ['meta_token', 'EA' + 'AC' + 'aB3dE6gH'.repeat(22), 'WHATSAPP_TOKEN=', '\n'],
    ['plaid_token', 'acc' + 'ess-sandbox-' + UUID, '{"access_token":"', '"}'],
    ['octopus_key', 'AP' + 'I-' + 'AB12CD'.repeat(5), 'octopus login --api-key ', ' --server https://acme.octopus.app'],
    ['segment_token', 'sg' + 'p_' + 'aB3d'.repeat(16), 'SEGMENT_PUBLIC_API_TOKEN=', '\n'],
    ['kong_token', 'kp' + 'at_' + 'aB3dE6g'.repeat(7), 'KONNECT_TOKEN=', '\n'],
  ];
  for (const [type, secret, before, after] of cases) {
    expect(redact(before + secret + after)).toBe(`${before}<redacted type='${type}'/>${after}`);
  }
  for (const text of [
    'mob-' + UUID, `/v1/rest-api-${UUID}`, UUID, 'access-control-allow-origin', 'API-GATEWAY', 'API-DOCUMENTATIONFORTHEPUBLICSERVICE', 'iVBOR/EAAC' + 'aB3d'.repeat(40),
  ]) expect(redact(text)).toBe(text);
});
