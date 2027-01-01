import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

test('redacts Zapier, Feishu, Google Chat, DingTalk and WeCom webhook URLs', () => {
  const cases: Array<[type: string, secret: string, before: string, after: string]> = [
    ['chat_webhook', 'abc12de', 'curl -d @body.json https://hooks.zapier.com/hooks/catch/1234567/', '/'],
    ['chat_webhook', '01234567-89ab-cdef-0123-456789abcdef', 'https://open.feishu.cn/open-apis/bot/v2/hook/', '\n'],
    ['chat_webhook', '01234567-89ab-cdef-0123-456789abcdef', 'LARK_URL=https://open.larksuite.com/open-apis/bot/v2/hook/', '\n'],
    ['chat_webhook', 'aB1_'.repeat(10) + 'xyz%3D', '{"url":"https://chat.googleapis.com/v1/spaces/AAAAbbbb/messages?token=', '"}'],
    ['chat_webhook', 'a1b2'.repeat(16), 'https://oapi.dingtalk.com/robot/send?access_token=', '\n'],
    ['chat_webhook', '01234567-89ab-cdef-0123-456789abcdef', 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=', '\n'],
  ];
  for (const [type, secret, before, after] of cases) {
    expect(redact(before + secret + after)).toBe(`${before}<redacted type='${type}'/>${after}`);
  }
  for (const text of [
    'https://docs.acme.example/hooks.zapier.com/hooks/catch/1234567/abc12de', 'https://open.feishu.cn/document/bot/v2/hook/guide-to-webhooks', 'https://hooks.zapier.com/hooks/catch/${ZAP_ID}/${ZAP_HOOK}',
  ]) expect(redact(text)).toBe(text);
});
