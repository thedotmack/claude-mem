import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;
const marker = "<redacted type='aws_bedrock_key'/>";

test('redacts long-term and short-term Amazon Bedrock API keys', () => {
  const long = 'AB' + 'SK' + 'Qm9k'.repeat(30) + '==';
  const short = 'bedrock-api' + '-key-YmVkcm9jay5hbWF6b25hd3MuY29t' + 'Lz9BY3Rpb249'.repeat(40);
  for (const key of [long, short]) {
    expect(redact(`export AWS_BEARER_TOKEN_BEDROCK=${key}`)).toBe(`export AWS_BEARER_TOKEN_BEDROCK=${marker}`);
    expect(redact(`{"AWS_BEARER_TOKEN_BEDROCK":"${key}"}`)).toBe(`{"AWS_BEARER_TOKEN_BEDROCK":"${marker}"}`);
  }
  for (const text of ['ABSKABCDEF', 'bedrock-api-key-rotation.md', `data:image/png;base64,iVBOR/ABSK${'a'.repeat(400)}`]) expect(redact(text)).toBe(text);
});
