import { expect, test } from 'bun:test';
import { detectLanguage } from '../../../src/services/smart-file-read/language-map.js';

test('detects the other markdown file extensions', () => {
  for (const name of ['README.mkd', 'notes.mkdn', 'guide.mdown', 'log.mdwn', 'intro.livemd']) {
    expect(detectLanguage(name)).toBe('markdown');
  }
  // Case-insensitive fallback and a non-markdown extension stay.
  expect(detectLanguage('NOTES.MKDOWN')).toBe('markdown');
  expect(detectLanguage('setup.sh')).toBe('bash');
  expect(detectLanguage('image.png')).toBe('unknown');
});
