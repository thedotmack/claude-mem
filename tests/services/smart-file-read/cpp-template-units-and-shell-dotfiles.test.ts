import { describe, expect, it } from 'bun:test';
import { detectLanguage } from '../../../src/services/smart-file-read/language-map.js';

describe('detectLanguage', () => {
  it('reads C++ template implementation units', () => {
    expect(detectLanguage('src/container.tcc')).toBe('cpp');
    expect(detectLanguage('src/matrix.txx')).toBe('cpp');
  });

  it('reads shell dotfiles that carry no other extension', () => {
    for (const name of ['.bashrc', '.bash_profile', '.bash_aliases', '.bash_logout', '.profile', '.zshrc', '.zshenv', '.zprofile', '.zlogin']) {
      expect(detectLanguage(`/home/dev/${name}`)).toBe('bash');
    }
  });

  it('still refuses names it cannot read', () => {
    expect(detectLanguage('/home/dev/config')).toBe('unknown');
    expect(detectLanguage('Makefile')).toBe('unknown');
  });
});
