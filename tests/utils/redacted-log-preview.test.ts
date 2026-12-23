import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { _resetRedactionConfigCache, redactedLogPreview } from '../../src/utils/redaction.js';

describe('redactedLogPreview', () => {
  const secret = 'sk-1234567890abcdef1234567890abcdef';
  const savedRedactEnabled = process.env.CLAUDE_MEM_REDACT_ENABLED;

  const setRedaction = (enabled: string | undefined) => {
    if (enabled === undefined) delete process.env.CLAUDE_MEM_REDACT_ENABLED;
    else process.env.CLAUDE_MEM_REDACT_ENABLED = enabled;
    _resetRedactionConfigCache();
  };

  beforeEach(() => setRedaction('true'));
  afterEach(() => setRedaction(savedRedactEnabled));

  it('replaces a key and keeps the text around it', () => {
    const preview = redactedLogPreview(`The key is ${secret} today`, 100);
    expect(preview).toContain('The key is <redacted');
    expect(preview).toEndWith(' today');
    expect(preview).not.toContain('sk-1234');
  });

  it('leaves no part of a key that crosses the cut', () => {
    const preview = redactedLogPreview(`${'a '.repeat(45)}${secret}`, 100);
    expect(preview).not.toContain('sk-1');
    expect(preview).toEndWith('...');
  });

  it('only shortens the text when redaction is off', () => {
    setRedaction('false');
    expect(redactedLogPreview('short', 100)).toBe('short');
    expect(redactedLogPreview('x'.repeat(101), 100)).toBe(`${'x'.repeat(100)}...`);
  });
});
