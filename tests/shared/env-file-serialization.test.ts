import { describe, it, expect } from 'bun:test';
import { parseEnv } from 'util';
import { serializeEnvFile } from '../../src/shared/EnvManager.js';

// The .env writer is the only caller, so the contract worth pinning is the one
// a reader sees: whatever serializeEnvFile writes, node's parseEnv must read it
// back byte for byte. A value that holds a quote of its own used to be wrapped
// in the same quote character, which truncated it at the first inner quote.
describe('serializeEnvFile writes values dotenv parses back unchanged', () => {
  const values: Record<string, string> = {
    PLAIN: 'sk-plain-value',
    WITH_SPACE: 'has space',
    WITH_HASH: 'has#hash',
    WITH_EQUALS: 'has=equals',
    DOUBLE_QUOTE_AND_SPACE: 'a "b c',
    SINGLE_QUOTE_AND_SPACE: "a 'b c",
    DOUBLE_QUOTE_HASH_EQUALS: 'a"#b=c',
    TRAILING_DOUBLE_QUOTE: 'value"',
    ONLY_DOUBLE_QUOTE: '"',
    ONLY_SINGLE_QUOTE: "'",
  };

  it('round-trips every value', () => {
    const parsed = parseEnv(serializeEnvFile(values));
    for (const [key, value] of Object.entries(values)) {
      expect({ key, value: parsed[key] }).toEqual({ key, value });
    }
  });

  it('keeps the file readable for the reader that opens it directly', () => {
    const file = serializeEnvFile(values);
    expect(file.startsWith('# claude-mem credentials\n')).toBe(true);
    expect(file.endsWith('\n')).toBe(true);
    expect(file.split('\n').filter(line => line.includes('='))).toHaveLength(Object.keys(values).length);
  });
});
