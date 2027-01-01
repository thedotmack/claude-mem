import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

test('redacts Discord bot tokens', () => {
  const older = ['MTk4' + 'NjIy'.repeat(5), 'Cl2FMQ', 'aB3-'.repeat(6) + 'kWs'].join('.');
  const current = ['MTAy' + 'OTQ4'.repeat(5) + 'Ng', 'GSwJyi', 'aB3_'.repeat(9) + 'l8'].join('.');
  for (const token of [older, current]) {
    for (const [before, after] of [
      ['DISCORD_TOKEN=', '\n'], ["client.login('", "');"], ['Authorization: Bot ', ''], ['{"stdout":"PORT=1\\n', '\\n"}'],
    ]) expect(redact(before + token + after)).toBe(`${before}<redacted type='discord_bot_token'/>${after}`);
  }
  for (const text of [
    'NotificationServiceFactory.create.initializeWithDefaultSettings()',
    'MTk4NjIyNDgzNDcxOTI1MjQ4',
  ]) expect(redact(text)).toBe(text);
});
