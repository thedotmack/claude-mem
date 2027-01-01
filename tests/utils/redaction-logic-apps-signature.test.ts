import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

test('redacts the signature of a Logic Apps or Power Automate trigger URL', () => {
  const cases: Array<[type: string, secret: string, before: string, after: string]> = [
    ['azure_sas_signature', 'aB1-_cD'.repeat(6) + 'Z', 'https://prod-12.westus.logic.azure.com:443/workflows/0a1b2c/triggers/manual/paths/invoke?api-version=2016-06-01&sp=%2Ftriggers%2Fmanual%2Frun&sv=1.0&sig=', '\n'],
    ['azure_sas_signature', 'aB1-_cD'.repeat(6) + 'Z', '{"url":"https://acme.api.powerplatform.com/powerautomate/automations/direct/workflows/0a1b2c/triggers/manual/paths/invoke?sp=%2Ftriggers%2Fmanual%2Frun\\u0026sv=1.0\\u0026sig=', '"}'],
  ];
  for (const [type, secret, before, after] of cases) {
    expect(redact(before + secret + after)).toBe(`${before}<redacted type='${type}'/>${after}`);
  }
  for (const text of [
    'https://acme.example/?sv=1.0&sig=short', 'https://acme.example/?sv=2.0&sig=' + 'a'.repeat(43),
  ]) expect(redact(text)).toBe(text);
});
