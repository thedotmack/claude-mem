// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'bun:test';
import { resolveEffectiveOpenRouterBaseUrl } from '../../src/shared/openrouter-effective-base-url.js';

describe('resolveEffectiveOpenRouterBaseUrl', () => {
  const CMEM = 'https://cmem.ai/api/inference/v1';
  const DEEPSEEK = 'https://api.deepseek.com/v1';
  const env = (values: Record<string, string | undefined>) => values as NodeJS.ProcessEnv;
  /** The lock tests name cmem.ai itself; a dev origin in the ambient env must not change the host. */
  const withProductionOrigin = (run: () => void) => {
    const saved = process.env.CMEM_PRO_ORIGIN;
    delete process.env.CMEM_PRO_ORIGIN;
    try {
      run();
    } finally {
      if (saved === undefined) delete process.env.CMEM_PRO_ORIGIN;
      else process.env.CMEM_PRO_ORIGIN = saved;
    }
  };

  it('prefers the configured slot value, then the bare OPENROUTER_BASE_URL fallback', () => {
    expect(resolveEffectiveOpenRouterBaseUrl(undefined, '', env({}))).toBe('');
    expect(resolveEffectiveOpenRouterBaseUrl(undefined, `  ${DEEPSEEK}  `, env({}))).toBe(DEEPSEEK);
    expect(resolveEffectiveOpenRouterBaseUrl(undefined, '', env({ OPENROUTER_BASE_URL: ` ${DEEPSEEK} ` }))).toBe(DEEPSEEK);
    expect(resolveEffectiveOpenRouterBaseUrl(undefined, 'https://configured.example/v1', env({ OPENROUTER_BASE_URL: DEEPSEEK })))
      .toBe('https://configured.example/v1');
  });

  it('treats non-string settings as unset instead of throwing', () => {
    expect(resolveEffectiveOpenRouterBaseUrl(123, 456, env({}))).toBe('');
    expect(resolveEffectiveOpenRouterBaseUrl(null, undefined, env({ OPENROUTER_BASE_URL: DEEPSEEK }))).toBe(DEEPSEEK);
  });

  it('keeps a persisted cmem base URL locked without an aliased environment override', () => {
    withProductionOrigin(() => {
      expect(resolveEffectiveOpenRouterBaseUrl(CMEM, DEEPSEEK, env({}))).toBe(CMEM);
      expect(resolveEffectiveOpenRouterBaseUrl(CMEM, DEEPSEEK, env({ OPENROUTER_BASE_URL: 'https://openrouter.ai/api/v1' })))
        .toBe(CMEM);
    });
  });

  it('releases the cmem lock for either environment spelling, including an explicit empty value', () => {
    withProductionOrigin(() => {
      const fallback = 'https://openrouter.ai/api/v1';
      expect(resolveEffectiveOpenRouterBaseUrl(CMEM, fallback, env({
        CLAUDE_MEM_OPENROUTER_BASE_URL: fallback,
      }))).toBe(fallback);
      expect(resolveEffectiveOpenRouterBaseUrl(CMEM, fallback, env({
        CLAUDE_MEM_OPENROUTER_SLOT_BASE_URL: fallback,
      }))).toBe(fallback);
      expect(resolveEffectiveOpenRouterBaseUrl(CMEM, '', env({
        CLAUDE_MEM_OPENROUTER_SLOT_BASE_URL: '',
        OPENROUTER_BASE_URL: fallback,
      }))).toBe(fallback);
    });
  });
});
