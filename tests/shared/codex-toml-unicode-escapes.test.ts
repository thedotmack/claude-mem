import { describe, expect, it } from 'bun:test';
import { readTomlBooleanInTable, tomlKeyPath } from '../../src/shared/codex-toml.js';

describe('codex-toml unicode escapes in quoted keys', () => {
  it('treats non-scalar escapes as a malformed key instead of throwing', () => {
    expect(tomlKeyPath(String.raw`"\U00110000" = true`)).toBeNull();
    expect(tomlKeyPath(String.raw`"\ud800" = true`)).toBeNull();
    expect(tomlKeyPath(String.raw`"\udfff" = true`)).toBeNull();
  });

  it('still decodes valid scalar escapes', () => {
    expect(tomlKeyPath(String.raw`"\U0001F600" = true`)?.keys).toEqual(['\u{1F600}']);
    expect(tomlKeyPath(String.raw`"en\u0061bled" = false`)?.keys).toEqual(['enabled']);
  });

  it('keeps reading the rest of the config after a malformed escape', () => {
    const content = String.raw`"\U00110000" = true` + '\n[features]\nhooks = false\n';
    expect(readTomlBooleanInTable(content, '[features]', 'hooks')).toBe(false);
  });
});
