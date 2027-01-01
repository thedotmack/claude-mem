import { expect, test } from 'bun:test';
import { detectLanguage } from '../../../src/services/smart-file-read/language-map.js';

test('detects the Ruby DSL files Rails and Rack run', () => {
  for (const file of ['config.ru', 'app/views/x.builder', 'app/views/x.jbuilder', 'app/views/x.rabl']) {
    expect(detectLanguage(file)).toBe('ruby');
  }
  // An unrelated extension stays unknown.
  expect(detectLanguage('app/views/x.html.erb')).toBe('unknown');
  expect(detectLanguage('setup.sh')).toBe('bash');
});
