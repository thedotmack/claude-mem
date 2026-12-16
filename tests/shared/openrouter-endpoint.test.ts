// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  OPENROUTER_ENDPOINT_CLASSES,
  OPENROUTER_ENDPOINT_LABELS,
  classifyOpenRouterEndpoint,
  configuredOpenRouterEndpointClass,
  isPersistedCmemTupleLocked,
  openRouterEndpointLabel,
  resolveEffectiveOpenRouterBaseUrl,
} from '../../src/shared/openrouter-endpoint.js';

const CMEM_GATEWAY_URL = 'https://cmem.ai/api/inference/v1';

function withCmemOrigin(origin: string | undefined, run: () => void): void {
  const saved = process.env.CMEM_PRO_ORIGIN;
  if (origin === undefined) delete process.env.CMEM_PRO_ORIGIN;
  else process.env.CMEM_PRO_ORIGIN = origin;
  try {
    run();
  } finally {
    if (saved === undefined) delete process.env.CMEM_PRO_ORIGIN;
    else process.env.CMEM_PRO_ORIGIN = saved;
  }
}

describe('classifyOpenRouterEndpoint', () => {
  it('classifies openrouter.ai URLs case-insensitively and ignores default port', () => {
    expect(classifyOpenRouterEndpoint('https://openrouter.ai/api/v1/chat/completions')).toBe('openrouter');
    expect(classifyOpenRouterEndpoint('https://OPENROUTER.AI:443/api/v1')).toBe('openrouter');
  });

  it('classifies lookalike, path-spoofed, custom, and malformed URLs as custom', () => {
    expect(classifyOpenRouterEndpoint('https://openrouter.ai.evil.example/v1')).toBe('custom');
    expect(classifyOpenRouterEndpoint('https://evil.example/openrouter.ai/v1')).toBe('custom');
    expect(classifyOpenRouterEndpoint('https://cmem.ai.evil.example/api/inference/v1')).toBe('custom');
    expect(classifyOpenRouterEndpoint('http://127.0.0.1:20128/v1')).toBe('custom');
    expect(classifyOpenRouterEndpoint('not a url')).toBe('custom');
  });

  it('classifies cmem.ai gateway URLs and custom CMEM_PRO_ORIGIN with base path as cmem', () => {
    withCmemOrigin(undefined, () => {
      expect(classifyOpenRouterEndpoint(CMEM_GATEWAY_URL)).toBe('cmem');
    });

    withCmemOrigin('http://localhost:3005/mock', () => {
      expect(classifyOpenRouterEndpoint('http://localhost:3005/mock/api/inference/v1')).toBe('cmem');
      expect(classifyOpenRouterEndpoint('http://localhost:3005/mockery/api/inference/v1')).toBe('custom');
    });
  });
});

describe('configuredOpenRouterEndpointClass', () => {
  it.each([
    [''],
    ['   '],
    [undefined],
    [null],
    [42],
    [{}],
  ])('treats blank or non-string %p as openrouter', (input) => {
    expect(configuredOpenRouterEndpointClass(input)).toBe('openrouter');
  });

  it('delegates non-empty URLs to classifyOpenRouterEndpoint', () => {
    withCmemOrigin(undefined, () => {
      expect(configuredOpenRouterEndpointClass(CMEM_GATEWAY_URL)).toBe('cmem');
    });
    expect(configuredOpenRouterEndpointClass('https://openrouter.ai/api/v1')).toBe('openrouter');
    expect(configuredOpenRouterEndpointClass('http://127.0.0.1:20128/v1')).toBe('custom');
  });
});

describe('openRouterEndpointLabel', () => {
  it('maps every endpoint class to its human-readable label', () => {
    expect(OPENROUTER_ENDPOINT_CLASSES).toEqual(['openrouter', 'cmem', 'custom']);
    expect(OPENROUTER_ENDPOINT_LABELS).toEqual({
      openrouter: 'openrouter.ai',
      cmem: 'cmem.ai',
      custom: 'custom',
    });
    expect(openRouterEndpointLabel('openrouter')).toBe('openrouter.ai');
    expect(openRouterEndpointLabel('cmem')).toBe('cmem.ai');
    expect(openRouterEndpointLabel('custom')).toBe('custom');
  });
});

describe('isPersistedCmemTupleLocked', () => {
  it('returns true when persisted base URL is cmem.ai and CLAUDE_MEM_OPENROUTER_BASE_URL is not in env', () => {
    withCmemOrigin(undefined, () => {
      expect(isPersistedCmemTupleLocked(CMEM_GATEWAY_URL, {})).toBe(true);
      expect(isPersistedCmemTupleLocked(CMEM_GATEWAY_URL, { OPENROUTER_BASE_URL: 'http://127.0.0.1:20128/v1' })).toBe(true);
    });
  });

  it('returns false when CLAUDE_MEM_OPENROUTER_BASE_URL is explicitly present in env (even empty)', () => {
    withCmemOrigin(undefined, () => {
      expect(isPersistedCmemTupleLocked(CMEM_GATEWAY_URL, { CLAUDE_MEM_OPENROUTER_BASE_URL: '' })).toBe(false);
    });
  });

  it('returns false for non-cmem persisted URLs or non-string values', () => {
    withCmemOrigin(undefined, () => {
      expect(isPersistedCmemTupleLocked('http://127.0.0.1:20128/v1', {})).toBe(false);
      expect(isPersistedCmemTupleLocked('https://openrouter.ai/api/v1', {})).toBe(false);
      expect(isPersistedCmemTupleLocked('', {})).toBe(false);
      expect(isPersistedCmemTupleLocked(42, {})).toBe(false);
      expect(isPersistedCmemTupleLocked(null, {})).toBe(false);
      expect(isPersistedCmemTupleLocked({}, {})).toBe(false);
    });
  });
});

describe('resolveEffectiveOpenRouterBaseUrl', () => {
  it('locks to persisted cmem.ai URL when CLAUDE_MEM_OPENROUTER_BASE_URL is absent from env', () => {
    withCmemOrigin(undefined, () => {
      expect(
        resolveEffectiveOpenRouterBaseUrl(CMEM_GATEWAY_URL, '', { OPENROUTER_BASE_URL: 'http://127.0.0.1:20128/v1' }),
      ).toBe(CMEM_GATEWAY_URL);
    });
  });

  it('allows explicit empty CLAUDE_MEM_OPENROUTER_BASE_URL to override persisted cmem.ai without falling through to OPENROUTER_BASE_URL', () => {
    withCmemOrigin(undefined, () => {
      expect(
        resolveEffectiveOpenRouterBaseUrl(CMEM_GATEWAY_URL, '', {
          CLAUDE_MEM_OPENROUTER_BASE_URL: '',
          OPENROUTER_BASE_URL: 'http://127.0.0.1:20128/v1',
        }),
      ).toBe('');
    });
  });

  it('falls back to OPENROUTER_BASE_URL only when persisted/configured are empty and CLAUDE_MEM_OPENROUTER_BASE_URL is absent', () => {
    expect(
      resolveEffectiveOpenRouterBaseUrl('', '', { OPENROUTER_BASE_URL: 'http://127.0.0.1:20128/v1' }),
    ).toBe('http://127.0.0.1:20128/v1');
  });

  it('prefers trimmed configuredBaseUrl over ambient OPENROUTER_BASE_URL', () => {
    expect(
      resolveEffectiveOpenRouterBaseUrl('', '  https://gateway.example/v1  ', { OPENROUTER_BASE_URL: 'http://other/v1' }),
    ).toBe('https://gateway.example/v1');
  });

  it('returns empty string when configured is empty and CLAUDE_MEM_OPENROUTER_BASE_URL is explicitly empty', () => {
    expect(
      resolveEffectiveOpenRouterBaseUrl('', '', {
        CLAUDE_MEM_OPENROUTER_BASE_URL: '',
        OPENROUTER_BASE_URL: 'http://other/v1',
      }),
    ).toBe('');
  });

  it('treats non-string inputs as empty string without throwing', () => {
    expect(resolveEffectiveOpenRouterBaseUrl(123, {}, {})).toBe('');
    expect(resolveEffectiveOpenRouterBaseUrl(null, 123, {})).toBe('');
  });
});

describe('acyclic dependency invariant', () => {
  const repoRoot = resolve(import.meta.dir, '../..');

  it.each([
    'src/shared/cmem-gateway.ts',
    'src/shared/SettingsDefaultsManager.ts',
    'src/shared/openrouter-base-url.ts',
  ])('%s does not import openrouter-endpoint', (relativePath) => {
    const content = readFileSync(resolve(repoRoot, relativePath), 'utf-8');
    expect(content).not.toContain('openrouter-endpoint');
  });
});
