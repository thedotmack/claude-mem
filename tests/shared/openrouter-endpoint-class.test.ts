import { describe, expect, it } from 'bun:test';
import {
  OPENROUTER_ENDPOINT_LABELS,
  classifyOpenRouterEndpoint,
  configuredEndpointClass,
  openRouterEndpointLabel,
} from '../../src/shared/openrouter-endpoint-class.js';

describe('openrouter endpoint class', () => {
  it('recognizes only the exact openrouter.ai host', () => {
    expect(classifyOpenRouterEndpoint('https://openrouter.ai/api/v1/chat/completions')).toBe('openrouter');
    expect(classifyOpenRouterEndpoint('https://OPENROUTER.AI:443/api/v1')).toBe('openrouter');
    expect(classifyOpenRouterEndpoint('https://openrouter.ai.evil.example/v1')).toBe('custom');
    expect(classifyOpenRouterEndpoint('https://example.com/openrouter.ai/v1')).toBe('custom');
    expect(classifyOpenRouterEndpoint('not a url')).toBe('custom');
  });

  it('treats a blank configured base URL as the default openrouter.ai endpoint', () => {
    expect(configuredEndpointClass('')).toBe('openrouter');
    expect(configuredEndpointClass('   ')).toBe('openrouter');
    expect(configuredEndpointClass(undefined)).toBe('openrouter');
    // A hand-edited settings.json can hold a non-string; the display must not
    // throw where the provider's request path treats the value as unset.
    expect(configuredEndpointClass(null)).toBe('openrouter');
    expect(configuredEndpointClass(123 as never)).toBe('openrouter');
    expect(configuredEndpointClass('https://api.deepseek.com/v1')).toBe('custom');
  });

  it('names each class for people, never by its internal spelling', () => {
    expect(openRouterEndpointLabel('openrouter')).toBe('openrouter.ai');
    expect(openRouterEndpointLabel('custom')).toBe('custom');
    // A new class must add its words here: the Record fails the typecheck otherwise.
    expect(OPENROUTER_ENDPOINT_LABELS).toEqual({ openrouter: 'openrouter.ai', custom: 'custom' });
    expect(Object.keys(OPENROUTER_ENDPOINT_LABELS).sort()).toEqual(['custom', 'openrouter']);
    expect(OPENROUTER_ENDPOINT_LABELS[configuredEndpointClass('')]).toBe('openrouter.ai');
    expect(OPENROUTER_ENDPOINT_LABELS[configuredEndpointClass('https://api.deepseek.com/v1')]).toBe('custom');
  });
});
