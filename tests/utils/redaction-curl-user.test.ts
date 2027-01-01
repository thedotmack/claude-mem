import { expect, test } from 'bun:test';
import { redactSensitive, scrubSecretsToKindMarkers } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;
const marker = "<redacted type='curl_user_password'/>";

const COMMANDS: ((password: string) => string)[] = [
  (p) => `curl -u admin:${p} https://ci.example.com/api`,
  (p) => `curl -sSfu admin:${p} https://ci.example.com/api`,
  (p) => `curl -uadmin:${p} https://ci.example.com/api`,
  (p) => `curl -X POST "https://ci.example.com/?a=1&b=2" --user 'admin:${p}'`,
  (p) => `curl https://ci.example.com \\\n  -H 'Accept: a; b' \\\n  --user "admin:${p}"`,
  (p) => `curl --user=admin:${p} -x proxy:3128 --proxy-user me:${p} https://ci.example.com`,
  (p) => `cd app && curl -u CORP\\admin:${p} https://ci.example.com | jq .`,
];

test('redacts the password given to curl with -u or --user', () => {
  for (const command of COMMANDS) {
    for (const form of [command, (p: string) => JSON.stringify({ command: command(p) })]) {
      expect(redact(form('hunter2!x@y'))).toBe(form(marker));
      expect(scrubSecretsToKindMarkers(form('hunter2!x@y'))).toBe(form('[REDACTED:API_KEY]'));
    }
  }
});

test('keeps variables, other commands that take -u, and colons elsewhere', () => {
  for (const text of [
    'curl -u "$USER:$PASS" https://ci.example.com',
    'curl -u admin:${{ secrets.PASS }} https://ci.example.com',
    'curl -s https://ci.example.com:8443/a && docker run -u 1000:1000 alpine',
    'curl -s https://ci.example.com\ndocker run -u 1000:1000 alpine',
    JSON.stringify({ command: 'curl -s https://ci.example.com\nsudo -u app:staff ls' }),
    'curl -u admin https://ci.example.com:8443/status',
    'curl -H "Accept: text/html" -o out:file https://ci.example.com',
  ]) expect(redact(text)).toBe(text);
});
