import { expect, it } from 'bun:test';
import { joinNames } from '../../../src/ui/my-work/src/setup/format';

const names = ['Claude Code', 'Codex', 'Gemini CLI'];

for (const [locale, two, three] of [
  ['pt-BR', 'Claude Code e Codex', 'Claude Code, Codex e Gemini CLI'],
  ['ru', 'Claude Code и Codex', 'Claude Code, Codex и Gemini CLI'],
  ['tr', 'Claude Code ve Codex', 'Claude Code, Codex ve Gemini CLI'],
  ['en', 'Claude Code and Codex', 'Claude Code, Codex and Gemini CLI'],
  ['fr', 'Claude Code et Codex', 'Claude Code, Codex et Gemini CLI'],
  ['ja', 'Claude Code、Codex', 'Claude Code、Codex、Gemini CLI'],
  ['zh-CN', 'Claude Code 和 Codex', 'Claude Code、Codex 和 Gemini CLI'],
] as const) {
  it('joins setup agent names in ' + locale, () => {
    expect(joinNames([], locale)).toBe('');
    expect(joinNames(names.slice(0, 1), locale)).toBe('Claude Code');
    expect(joinNames(names.slice(0, 2), locale)).toBe(two);
    expect(joinNames(names, locale)).toBe(three);
  });
}

it('keeps the Korean list conjunction', () => {
  const joined = joinNames(names, 'ko');
  expect(joined).toBe(new Intl.ListFormat('ko', { type: 'conjunction' }).format(names));
  expect(joined).not.toContain(' and ');
});
