import { describe, expect, it } from 'bun:test';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';

/**
 * F6 (page-16), restated by the design pass (Phase 11, one look with My Work): the viewer keeps to the token sheet at
 * the top of viewer-template.html: its type sizes, Geist for words and Geist Mono for ids and logs (the logo word's
 * Monaspace Radon is gone), My Work's three breakpoints and one corner radius per kind of element. A new size, face,
 * width or radius has to be added to the sheet and to these lists together.
 */
const template = readFileSync(join(import.meta.dir, '../../src/ui/viewer-template.html'), 'utf-8');
const styles = template.match(/<style>([\s\S]*?)<\/style>/)![1].replace(/\/\*[\s\S]*?\*\//g, '');

// The sheet's sizes (Codex's design.css, as My Work uses them). 16 is the body and every field: iOS Safari zooms the
// page into a field whose text is under 16px. The page title is clamp(38px, 3.55vw, 53px), 34px on a phone.
const TYPE_SIZES = ['12px', '13px', '14px', '15px', '16px', '17px', '18px', '20px', '22px', '24px', '26px', '28px', '34px', 'clamp(38px, 3.55vw, 53px)'];
const FONT_FAMILIES = ['inherit', 'var(--font-terminal)', 'var(--font-sans)'];
const BREAKPOINTS = ['767px', '1023px', '1279px'];
const RADII = ['0', '2px', '4px', '6px', '8px', '10px', '14px', '999px', '50%'];

/** Every value of one CSS property in the stylesheet, without !important. */
function values(property: string): string[] {
  return [...styles.matchAll(new RegExp(`(?:^|[;{\\s])${property}\\s*:\\s*([^;}]+)`, 'g'))]
    .map(match => match[1].replace(/!important/, '').trim());
}

describe('viewer token sheet', () => {
  it('uses only the six type sizes', () => {
    const off = values('font-size').filter(value => !TYPE_SIZES.includes(value) && value !== 'inherit');
    expect(off).toEqual([]);
  });

  it('uses Geist for words and Geist Mono for ids and logs, both from the sheet\'s two font tokens', () => {
    // The two faces are declared once each per script range (@font-face) and named only by the tokens.
    const declared = [...styles.matchAll(/@font-face\s*\{[^}]*font-family:\s*'([^']+)'/g)].map(match => match[1]);
    expect([...new Set(declared)].sort()).toEqual(['Geist Mono Variable', 'Geist Variable']);
    expect(styles).not.toContain('Monaspace');
    const off = values('font-family').filter(value => !FONT_FAMILIES.includes(value) && !/^'Geist (Mono )?Variable'$/.test(value));
    expect(off).toEqual([]);
  });

  it('switches at My Work\'s breakpoints only', () => {
    const widths = [...styles.matchAll(/@media[^{]*?(?:max|min)-width\s*:\s*(\d+px)/g)].map(match => match[1]);
    expect(widths.length).toBeGreaterThan(0);
    expect(widths.filter(width => !BREAKPOINTS.includes(width))).toEqual([]);
  });

  it('gives each kind of element one corner radius', () => {
    const off = values('border-radius').flatMap(value => value.split(/\s+/)).filter(part => !RADII.includes(part));
    expect(off).toEqual([]);
  });

  it('keeps sizes, faces and radii out of the components\' inline styles', () => {
    const root = join(import.meta.dir, '../../src/ui/viewer');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.tsx?$/.test(entry)) files.push(path);
      }
    };
    walk(root);
    const offenders = files.filter(path => /\b(fontSize|fontFamily|borderRadius)\s*:/.test(readFileSync(path, 'utf-8')));
    expect(offenders).toEqual([]);
  });
});
