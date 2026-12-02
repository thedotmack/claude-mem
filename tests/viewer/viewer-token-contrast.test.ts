import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { TINTED_MARK_TONES } from '../../src/ui/viewer/components/RecordKind';

const viewerTemplate = readFileSync(join(import.meta.dir, '../../src/ui/viewer-template.html'), 'utf-8');

/** Custom properties declared in the first rule that opens with `ruleOpener` (same parser as theme-tokens.test.ts). */
function themeTokens(ruleOpener: string): Record<string, string> {
  const start = viewerTemplate.indexOf(ruleOpener);
  expect(start).toBeGreaterThan(-1);
  const body = viewerTemplate.slice(start + ruleOpener.length, viewerTemplate.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(match => [match[1], match[2].trim()]));
}

/** WCAG 2.x relative luminance of a #rrggbb colour. */
function luminance(hex: string): number {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) throw new Error(`Not a #rrggbb colour: ${hex}`);
  const channels = [0, 2, 4].map(offset => parseInt(match[1].slice(offset, offset + 2), 16) / 255)
    .map(channel => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

/** WCAG contrast ratio, (L1 + 0.05) / (L2 + 0.05). */
function contrast(foreground: string, background: string): number {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

const themes = {
  light: themeTokens('[data-theme="light"] {'),
  dark: themeTokens('[data-theme="dark"] {'),
};

/** Surfaces a panel, the page or the bar can put text or a control on (design pass Phase 11: no tinted cards). */
const SURFACES = ['--color-bg-primary', '--color-bg-card', '--color-bg-header', '--color-bg-card-hover'];
const TONES = TINTED_MARK_TONES;

/** [what, foreground tokens, background tokens, minimum ratio]. Text 4.5:1 (WCAG 1.4.3); control edges, focus and marks 3:1 (1.4.11). */
const PAIRS: Array<[string, string[], string[], number]> = [
  ['body and meta text', ['--color-text-primary', '--color-text-secondary', '--color-text-tertiary'], [...SURFACES, '--color-bg-control-hover'], 4.5],
  ['links, the page shown, selected tabs', ['--color-accent-primary'], SURFACES, 4.5],
  ['the page shown in the bar, on its tint', ['--color-tone-green'], ['--color-tone-green-bg'], 4.5],
  // The card menu's "Delete observation…" sits on the hover fill while it is pointed at or focused.
  ['delete and error text', ['--color-accent-error'], [...SURFACES, '--color-bg-control-hover'], 4.5],
  ['primary button', ['--color-text-button'], ['--color-bg-button', '--color-bg-button-hover'], 4.5],
  ['control edges', ['--color-border-control'], [...SURFACES, '--color-bg-input', '--color-bg-control-hover'], 3],
  ['focus ring', ['--color-accent-focus'], ['--color-bg-primary', '--color-bg-card', '--color-bg-header'], 3],
  ['log levels', ['--color-log-debug', '--color-log-info', '--color-log-warn', '--color-log-error', '--color-log-success', '--color-log-component'], ['--color-bg-primary', '--color-bg-card'], 4.5],
  ...TONES.map(tone => [`the ${tone} record and session mark on its tint`, [`--color-tone-${tone}`], [`--color-tone-${tone}-bg`], 3] as [string, string[], string[], number]),
];

describe('viewer token contrast', () => {
  for (const [themeName, tokens] of Object.entries(themes)) {
    it(`meets the text, control-edge and focus contrast floors in the ${themeName} theme`, () => {
      const failures: string[] = [];
      for (const [what, foregrounds, backgrounds, minimum] of PAIRS) {
        for (const foreground of foregrounds) {
          for (const background of backgrounds) {
            const foregroundValue = tokens[foreground];
            const backgroundValue = tokens[background];
            if (!foregroundValue || !backgroundValue) { failures.push(`${what}: ${foreground} or ${background} is not defined`); continue; }
            const ratio = contrast(foregroundValue, backgroundValue);
            if (ratio < minimum) failures.push(`${what}: ${foreground} ${foregroundValue} on ${background} ${backgroundValue} is ${ratio.toFixed(2)}:1, needs ${minimum}:1`);
          }
        }
      }
      expect(failures).toEqual([]);
    });
  }

  it('keeps the decorative border token shared with the scrollbar thumb, and control edges on their own token', () => {
    // The scrollbar thumb and the decorative borders share one colour (My Work's --border, design pass Phase 11);
    // control edges use their own 3:1 token (My Work's --control-edge).
    for (const tokens of Object.values(themes)) {
      expect(tokens['--color-bg-scrollbar-thumb']).toBe(tokens['--color-border-primary']);
      expect(tokens['--color-border-control']).not.toBe(tokens['--color-border-primary']);
    }
  });

  it('takes its colours from My Work (design pass Phase 11: one look)', () => {
    const myWork = readFileSync(join(import.meta.dir, '../../src/ui/my-work/src/index.css'), 'utf-8');
    const myWorkTokens = (opener: string) => {
      const start = myWork.indexOf(opener);
      const body = myWork.slice(start + opener.length, myWork.indexOf('}', start));
      return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(match => [match[1], match[2].trim()]));
    };
    const pairs: Array<[string, string]> = [
      ['--color-bg-primary', '--background'], ['--color-bg-card', '--card'], ['--color-bg-secondary', '--muted'],
      ['--color-text-primary', '--foreground'], ['--color-text-secondary', '--muted-foreground'], ['--color-border-primary', '--border'],
      ['--color-border-control', '--control-edge'], ['--color-bg-button', '--primary'], ['--color-text-button', '--primary-foreground'],
      ['--color-accent-focus', '--ring'], ['--color-accent-error', '--destructive'], ['--color-accent-primary', '--place-active-foreground'],
      // The brain mark's orange beside the product name, one token in each stylesheet.
      ['--color-brand-mark', '--brand-mark'],
    ];
    for (const [themeName, opener] of [['light', ':root {'], ['dark', '.dark {']] as const) {
      const mine = myWorkTokens(opener);
      for (const [viewerToken, myWorkToken] of pairs) expect(`${viewerToken} ${themes[themeName][viewerToken]}`).toBe(`${viewerToken} ${mine[myWorkToken]}`);
    }
  });

  it('never paints a hovered plain button with the blue fill', () => {
    // The global button rules carry no specificity, so every component's own hover wins,
    // and the default hover is the neutral control-hover surface.
    expect(/\n\s*button:hover:not\(:disabled\)\s*\{/.test(viewerTemplate)).toBe(false);
    expect(/:where\(button:hover:not\(:disabled\)\)[^{]*\{[^}]*--color-bg-control-hover/.test(viewerTemplate)).toBe(true);
  });
});
