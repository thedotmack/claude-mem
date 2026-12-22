import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import postcss from 'postcss';

const viewer = readFileSync(new URL('../../src/ui/viewer-template.html', import.meta.url), 'utf8');
const myWork = readFileSync(new URL('../../src/ui/my-work/src/index.css', import.meta.url), 'utf8');

for (const [name, css] of [
  ['Memory viewer', viewer.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? ''],
  ['My Work', myWork],
] as const) {
  const japaneseRules: postcss.Rule[] = [];
  postcss.parse(css).walkRules(/:lang\(ja\)/, rule => { japaneseRules.push(rule); });
  const declarations = japaneseRules.flatMap(rule => rule.nodes.filter(node => node.type === 'decl'));
  const fallback = declarations.find(node => node.prop === '--japanese-font-fallbacks')?.value ?? '';
  const serifRules = japaneseRules.filter(rule => rule.selector.includes('[data-font="serif"]'));

  it(`${name} uses Japanese line breaking and keeps heading phrases together`, () => {
    expect(declarations.some(node => node.prop === 'line-break' && node.value === 'strict')).toBe(true);
    expect(declarations.some(node => node.prop === 'word-break' && node.value === 'auto-phrase')).toBe(true);
  });

  it(`${name} prefers Japanese faces in the default, sans and mono choices`, () => {
    const japaneseFonts = ['Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Yu Gothic UI', 'Noto Sans JP', 'Meiryo'];
    const stacks = declarations.filter(node => node.prop === '--font-sans'
      && !serifRules.some(rule => rule.nodes.includes(node)));
    expect(stacks).toHaveLength(3);

    for (const stack of stacks) {
      const names = stack.value.replace('var(--japanese-font-fallbacks)', fallback)
        .split(',').map(font => font.trim().replace(/^['"]|['"]$/g, ''));
      expect(names.filter(font => japaneseFonts.includes(font))).toEqual(japaneseFonts);
      expect(names.indexOf('Meiryo')).toBeLessThan(names.findIndex(font => /^(sans-serif|serif|monospace)$/.test(font)));
      const firstChineseFont = names.findIndex(font => /\b(SC|TC)\b/.test(font));
      if (firstChineseFont >= 0) expect(names.indexOf('Meiryo')).toBeLessThan(firstChineseFont);
    }
  });

  it(`${name} prefers Japanese serif faces in the serif choice`, () => {
    const stacks = serifRules.flatMap(rule => rule.nodes.filter(node => node.type === 'decl' && node.prop === '--font-sans'));
    expect(stacks).toHaveLength(1);
    const stack = stacks[0].value.replace('var(--japanese-font-fallbacks)', fallback);
    expect(stack).toMatch(/['"]Hiragino Mincho ProN['"]\s*,(?:[^,]*,)*\s*serif\s*$/);
    expect(stack).not.toContain('Hiragino Sans');
  });
}
