import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectLanguage, LANG_MAP } from '../../../src/services/smart-file-read/language-map.js';
import { searchCodebase } from '../../../src/services/smart-file-read/search.js';

describe('language-map', () => {
  it('maps extensions to smart-file-read languages', () => {
    expect(detectLanguage('/repo/src/handler.ts')).toBe('typescript');
    expect(detectLanguage('/repo/docs/guide.md')).toBe('markdown');
    expect(LANG_MAP['.yaml']).toBe('yaml');
    expect(detectLanguage('/repo/src/Counter.pas')).toBe('pascal');
    expect(detectLanguage('/repo/src/App.dpr')).toBe('pascal');
    expect(detectLanguage('/repo/src/Counter.pp')).toBe('pascal');
  });

  it('maps Python stubs and .hxx headers like their sibling extensions', () => {
    expect(detectLanguage('/repo/typings/api.pyi')).toBe('python');
    expect(detectLanguage('/repo/include/widget.hxx')).toBe('cpp');
  });

  it('maps the other names Ruby, C++, Scala and Markdown files go by', () => {
    for (const file of ['lib/tasks/db.rake', 'widget.gemspec', 'Widget.podspec']) expect(detectLanguage(file)).toBe('ruby');
    for (const file of ['vector.inl', 'vector.ipp', 'vector.tpp', 'Blink.ino']) expect(detectLanguage(file)).toBe('cpp');
    expect(detectLanguage('build.sbt')).toBe('scala');
    expect(detectLanguage('CHANGELOG.markdown')).toBe('markdown');
  });

  it('maps PHP template and legacy version extensions to PHP', () => {
    for (const file of ['templates/header.phtml', 'legacy/page.php3', 'legacy/page.php5', 'app/controller.php7', 'app/controller.php8']) {
      expect(detectLanguage(file)).toBe('php');
    }
  });

  it('answers unknown for an extension it has no grammar for', () => {
    expect(detectLanguage('/repo/package.json')).toBe('unknown');
    expect(detectLanguage('/repo/Makefile')).toBe('unknown');
    // .inc is shared by PHP, C and assembler includes; parsing them as Pascal
    // would return wrong symbols instead of the honest plain-text fallback.
    expect(detectLanguage('/repo/include/config.inc')).toBe('unknown');
  });

  it('matches extensions case-insensitively', () => {
    expect(detectLanguage('/repo/tools/build.PY')).toBe('python');
  });

  it('distinguishes C++ .C and .H files from C .c and .h files', () => {
    expect(detectLanguage('Counter.C')).toBe('cpp');
    expect(detectLanguage('Counter.H')).toBe('cpp');
    expect(detectLanguage('counter.c')).toBe('c');
    expect(detectLanguage('counter.h')).toBe('c');
  });

  it('search scans every mapped extension without native symbol extraction', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-mem-search-extensions-'));
    try {
      const extensions = Object.keys(LANG_MAP);
      // Keep case-only extension pairs distinct on case-insensitive filesystems.
      for (const [i, ext] of extensions.entries()) writeFileSync(join(dir, `probe${i}${ext}`), 'probe');
      const result = await searchCodebase(dir, 'probe', { skipSymbolExtraction: true });
      expect(result.totalFilesScanned).toBe(extensions.length);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
