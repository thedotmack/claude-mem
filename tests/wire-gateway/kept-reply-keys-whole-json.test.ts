// Conservation of the magpie `keep` exemption in whole-JSON replies.
//
// A kept key (url, model, id, name, ...) is never masked in the request and is
// left alone when a streamed reply is restored (isKeptReplyString), so a
// placeholder that ends up in one of those fields — a model echoing the
// placeholder it saw in its prompt — is not turned back into the real secret.
// The whole-JSON restore path (restoreJsonText) skipped that exemption and put
// the secret back into the kept field. Both paths now agree.
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { rmSync } from 'fs';
import { join } from 'path';
import { WIRE_GATEWAY_DIR } from '../../src/shared/paths.js';
import { OutboundRedactionPlaceholders } from '../../src/services/wire-gateway/privacy/outbound-redaction.js';
import { PlaceholderRestoringResponse } from '../../src/services/wire-gateway/privacy/placeholder-restoring-response.js';

const testRoot = join(WIRE_GATEWAY_DIR, 'kept-reply-keys-whole-json-test');
const keyFilePath = join(testRoot, 'redact.key');
const openaiKey = 'sk-proj-abcdEFGH1234ijklMNOP5678qrst';

let placeholders: OutboundRedactionPlaceholders;

beforeEach(() => {
  rmSync(testRoot, { recursive: true, force: true });
  placeholders = new OutboundRedactionPlaceholders({ keyFilePath });
});
afterEach(() => rmSync(testRoot, { recursive: true, force: true }));

/** Feed `allText` to a restorer `pieceSize` bytes at a time and collect what the agent gets. */
function restoreWholeJson(body: string): string {
  const restorer = new PlaceholderRestoringResponse({ placeholders, contentType: 'application/json', contentEncoding: null });
  const bytes = new TextEncoder().encode(body);
  const output = [...restorer.push(bytes), ...restorer.finish()];
  return output.map(chunk => new TextDecoder().decode(chunk)).join('');
}

describe('whole-JSON reply restore keeps the kept-key exemption', () => {
  it('does not put a secret back into a kept key (url, model, id)', () => {
    const placeholder = placeholders.maskText(openaiKey).text;

    const reply = JSON.stringify({
      id: placeholder,
      model: placeholder,
      url: `https://example.test/?key=${placeholder}`,
      output_text: `use ${placeholder}`,
    });

    const restored = restoreWholeJson(reply);
    const parsed = JSON.parse(restored) as { id: string; model: string; url: string; output_text: string };

    // Kept keys keep the placeholder text; the free text gets the value back.
    expect(parsed.id).toBe(placeholder);
    expect(parsed.model).toBe(placeholder);
    expect(parsed.url).toBe(`https://example.test/?key=${placeholder}`);
    expect(parsed.output_text).toBe(`use ${openaiKey}`);
  });

  it('still restores a kept key inside a tool call\'s arguments', () => {
    const placeholder = placeholders.maskText(openaiKey).text;
    const reply = JSON.stringify({
      type: 'function_call',
      arguments: JSON.stringify({ url: placeholder }),
    });

    const restored = restoreWholeJson(reply);
    const parsed = JSON.parse(restored) as { arguments: string };
    expect(JSON.parse(parsed.arguments).url).toBe(openaiKey);
  });

  it.each<[string, (input: Record<string, unknown>) => unknown]>([
    ['Anthropic tool_use', input => ({ type: 'message', content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', id: 'toolu_1', name: 'fetch', input }] })],
    ['Bedrock toolUse', input => ({ output: { message: { content: [{ toolUse: { toolUseId: 't1', name: 'fetch', input } }] } } })],
    ['Gemini functionCall', args => ({ candidates: [{ content: { parts: [{ functionCall: { name: 'fetch', args } }] } }] })],
  ])('restores kept key names inside the arguments object of a whole %s reply', (_label, replyWithToolArguments) => {
    const placeholder = placeholders.maskText(openaiKey).text;
    const toolArguments = (value: string) => ({ url: value, data: value, nested: { id: value } });

    const restored = restoreWholeJson(JSON.stringify(replyWithToolArguments(toolArguments(placeholder))));

    expect(JSON.parse(restored)).toEqual(replyWithToolArguments(toolArguments(openaiKey)));
  });
});
