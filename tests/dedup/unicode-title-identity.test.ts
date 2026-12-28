import { describe, expect, it } from 'bun:test';
import { classifyPair } from '../../src/services/dedup/nearDuplicate.js';
import { exactTitleMatch, normalizeTitle, tokenizeWs } from '../../src/services/dedup/normalize.js';

const thresholds = { cosineThreshold: 0.9, vetoThetaIdf: 1 };

describe('Unicode title identity', () => {
  it('still refuses exact identity for standalone combining marks', () => {
    expect(normalizeTitle('\u0301')).toBe('');
    expect(classifyPair('\u0301', '\u0301', () => 1, thresholds).tier).toBe('none');
  });

  it('folds Turkish dotted capital I the way the word matchers do', () => {
    expect(normalizeTitle('İSTANBUL istemci düzeltildi')).toBe('istanbul istemci düzeltildi');
    expect(normalizeTitle('İSTANBUL istemci düzeltildi')).toBe('istanbul istemci düzeltildi');
    expect(exactTitleMatch('İSTANBUL istemci düzeltildi', 'istanbul istemci düzeltildi')).toBe(true);
    expect(tokenizeWs('İSTANBUL istemci')).toEqual(['istanbul', 'istemci']);
  });

  it('tokenizes canonically equivalent spellings identically', () => {
    expect(tokenizeWs('café fix')).toEqual(tokenizeWs('café fix'));
  });
});
