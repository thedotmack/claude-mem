import { describe, it, expect } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';

const viewerTemplate = readFileSync(join(import.meta.dir, '../../src/ui/viewer-template.html'), 'utf-8');

/** Custom properties declared in the first rule that opens with `ruleOpener`. */
function themeTokens(ruleOpener: string): Record<string, string> {
  const start = viewerTemplate.indexOf(ruleOpener);
  expect(start).toBeGreaterThan(-1);
  const body = viewerTemplate.slice(start + ruleOpener.length, viewerTemplate.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(match => [match[1], match[2].trim()]));
}

const lightTheme = themeTokens('[data-theme="light"] {');
const darkTheme = themeTokens('[data-theme="dark"] {');
// Applies before the theme hook sets data-theme, so the page never flashes light first.
const systemDarkFallback = themeTokens(':root:not([data-theme]) {');

describe('viewer theme tokens', () => {
  it('mirrors every dark theme token in the system-dark fallback', () => {
    expect(Object.keys(darkTheme).length).toBeGreaterThan(0);
    expect(systemDarkFallback).toEqual(darkTheme);
  });

  it('defines every colour, shadow and font token the stylesheet reads, in both themes', () => {
    // Any var() read of a theme token counts: with or without spaces or a fallback value. (The tool badges' tokens went
    // with the badges in the design pass, Phase 11; this keeps every token still read defined in both themes.)
    const read = new Set([...viewerTemplate.matchAll(/var\(\s*(--(?:color|shadow|font)-[\w-]+)/g)].map(match => match[1]));
    expect(read.size).toBeGreaterThan(20);
    const missing = [...read].filter(token => !(token in lightTheme) || !(token in darkTheme));
    expect(missing).toEqual([]);
  });

  it('declares color-scheme for light, dark, and system-dark fallback and styles native selects consistently', () => {
    const ruleBody = (selector: string) => {
      const escaped = selector.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
      const match = viewerTemplate.match(new RegExp(`^\\s*${escaped}\\s*\\{([^}]*)\\}`, 'm'));
      expect(match).not.toBeNull();
      return match![1];
    };
    expect(ruleBody('[data-theme="light"]')).toContain('color-scheme: light;');
    expect(ruleBody('[data-theme="dark"]')).toContain('color-scheme: dark;');
    expect(ruleBody(':root:not([data-theme])')).toContain('color-scheme: dark;');
    for (const selector of ['.mem-select', '.settings-page .form-field select']) {
      const body = ruleBody(selector);
      expect(body).toContain('appearance: none;');
      expect(body).toContain('background-image: var(--select-chevron);');
    }
  });
});
