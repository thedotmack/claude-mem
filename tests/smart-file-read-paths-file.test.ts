import { describe, expect, test } from 'bun:test';
import { pathsFileContents, pathsFileSafeFiles } from '../src/services/smart-file-read/paths-file.js';

describe('tree-sitter --paths manifest', () => {
  test('writes one path per line, ending with a newline', () => {
    expect(pathsFileContents(['/repo/a.ts', '/repo/b.ts'])).toBe('/repo/a.ts\n/repo/b.ts\n');
  });

  test('drops names that would split into two entries', () => {
    const files = ['/repo/ok.ts', '/repo/evil\n/etc/passwd', '/repo/cr\rname.ts'];
    expect(pathsFileSafeFiles(files)).toEqual(['/repo/ok.ts']);
    expect(pathsFileContents(files)).toBe('/repo/ok.ts\n');
  });

  test('returns null when nothing in the batch is safe to list', () => {
    expect(pathsFileContents(['/repo/a\nb'])).toBeNull();
    expect(pathsFileContents([])).toBeNull();
  });

  test('keeps Windows separators untouched', () => {
    expect(pathsFileContents(['C:\\repo\\a.ts'])).toBe('C:\\repo\\a.ts\n');
  });
});
