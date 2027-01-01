import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

test('redacts registry logins in a Docker config', () => {
  const cases: Array<[type: string, secret: string, before: string, after: string]> = [
    ['docker_config_auth', btoa('acme:hunter2hunter2'), '{\n\t"auths": {\n\t\t"ghcr.io": {\n\t\t\t"auth": "', '"\n\t\t}\n\t}\n}'],
    ['docker_config_auth', 'bG9uZ2xvZ2luOnBhc3Nwbxyz'.replace(/[0-9]/g, 'Q'), '{"auth":"', '"}'],
    ['docker_config_auth', btoa('acme:hunter2'), '{"output":"{\\"auth\\": \\"', '\\"}"}'],
  ];
  for (const [type, secret, before, after] of cases) {
    expect(redact(before + secret + after)).toBe(`${before}<redacted type='${type}'/>${after}`);
  }
  for (const text of [
    '{"auth": "serviceAccount"}', '{"auth": "oauth2"}', '{"auth": "none"}', '{"auth": "required-for-v2-api"}',
  ]) expect(redact(text)).toBe(text);
});
