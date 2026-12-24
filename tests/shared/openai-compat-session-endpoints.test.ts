import { describe, expect, it } from 'bun:test';
import {
  MAX_MODEL_ID_LENGTH,
  MAX_SESSION_ENDPOINTS,
  MAX_SESSION_MODEL_MAP_ENTRIES,
  parseOpenAICompatSessionEndpoints,
  redactUserinfo,
} from '../../src/shared/openai-compat-session-endpoints.js';

const VALID = JSON.stringify({
  'opencode-go': {
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    modelMap: { 'deepseek-v4.1-flash': 'deepseek-v4.1-flash' },
  },
  local: { baseUrl: 'http://127.0.0.1:1234/v1' },
});

describe('CLAUDE_MEM_OPENAI_COMPAT_SESSION_ENDPOINTS', () => {
  it('parses one endpoint per provider with an optional model map', () => {
    const parsed = parseOpenAICompatSessionEndpoints(VALID);
    expect(parsed.warning).toBeUndefined();
    expect([...parsed.endpoints.keys()]).toEqual(['opencode-go', 'local']);
    expect(parsed.endpoints.get('opencode-go')).toEqual({
      baseUrl: 'https://opencode.ai/inference/go/openai/v1',
      modelMap: { 'deepseek-v4.1-flash': 'deepseek-v4.1-flash' },
    });
    expect(parsed.endpoints.get('local')).toEqual({ baseUrl: 'http://127.0.0.1:1234/v1' });
  });

  it('keeps keyIndexes as de-duplicated pool positions', () => {
    const parsed = parseOpenAICompatSessionEndpoints(JSON.stringify({
      vendor: { baseUrl: 'https://vendor.example/v1', keyIndexes: [2, 0, 2] },
    }));
    expect(parsed.warning).toBeUndefined();
    expect(parsed.endpoints.get('vendor')).toEqual({ baseUrl: 'https://vendor.example/v1', keyIndexes: [2, 0] });
  });

  it('drops an entry whose keyIndexes is malformed instead of sending it every key', () => {
    // keyIndexes decides which secrets leave for a host: a bad list must never
    // fall back to "every key in the pool".
    const parsed = parseOpenAICompatSessionEndpoints(JSON.stringify({
      empty: { baseUrl: 'https://a.example/v1', keyIndexes: [] },
      negative: { baseUrl: 'https://b.example/v1', keyIndexes: [-1] },
      fraction: { baseUrl: 'https://c.example/v1', keyIndexes: [0.5] },
      text: { baseUrl: 'https://d.example/v1', keyIndexes: ['0'] },
      scalar: { baseUrl: 'https://e.example/v1', keyIndexes: 0 },
      ok: { baseUrl: 'https://ok.example/v1', keyIndexes: [1] },
    }));
    expect([...parsed.endpoints.keys()]).toEqual(['ok']);
    expect(parsed.warning).toContain('ignored invalid entries for provider ids: empty, negative, fraction, text, scalar');
  });

  it('treats only an absent or blank string as off, without a warning', () => {
    for (const value of [undefined, null, '', '   ']) {
      expect(parseOpenAICompatSessionEndpoints(value)).toEqual({ endpoints: new Map() });
    }
  });

  it('warns for a non-string value, invalid JSON, an array or a non-object', () => {
    for (const value of [42, 'not json', '[]', 'null']) {
      const parsed = parseOpenAICompatSessionEndpoints(value);
      expect(parsed.endpoints.size).toBe(0);
      expect(parsed.warning).toContain('CLAUDE_MEM_OPENAI_COMPAT_SESSION_ENDPOINTS');
    }
  });

  it('tells an object written in settings.json that the value must be a JSON string', () => {
    // The common mistake is writing the map as an object; the setting is the
    // JSON text, so the warning must not ask for yet another object.
    const parsed = parseOpenAICompatSessionEndpoints({});
    expect(parsed.endpoints.size).toBe(0);
    expect(parsed.warning).toContain('must be a JSON string containing an object');
    expect(parsed.warning).not.toContain('must be a JSON object mapping');
  });

  it('skips invalid entries but keeps valid ones, without echoing a secret field', () => {
    const parsed = parseOpenAICompatSessionEndpoints(JSON.stringify({
      'no-url': {},
      'bad-scheme': { baseUrl: 'file:///etc/passwd' },
      userinfo: { baseUrl: 'https://user:pass@example.com/v1', apiKey: 'sk-secret' },
      'bad-map': { baseUrl: 'https://x.example/v1', modelMap: ['nope'] },
      ok: { baseUrl: 'https://ok.example/v1' },
    }));
    expect([...parsed.endpoints.keys()]).toEqual(['ok']);
    expect(parsed.warning).toContain('no-url');
    expect(parsed.warning).not.toContain('sk-secret');
    expect(parsed.warning).not.toContain('user:pass');
  });

  it('warns once for an unknown field on a valid entry, naming the provider only', () => {
    const parsed = parseOpenAICompatSessionEndpoints(JSON.stringify({
      'provider-zeta': { baseUrl: 'https://p.example/v1', apiKey: 'sk-secret' },
    }));
    expect(parsed.endpoints.get('provider-zeta')).toEqual({ baseUrl: 'https://p.example/v1' });
    expect(parsed.warning).toContain('provider ids: provider-zeta');
    expect(parsed.warning).not.toContain('sk-secret');
    expect(parsed.warning).not.toContain('apiKey');
  });

  it('rejects model-map keys with whitespace or control characters', () => {
    const parsed = parseOpenAICompatSessionEndpoints(JSON.stringify({
      'provider-zeta': {
        baseUrl: 'https://p.example/v1',
        modelMap: { 'good-id': 'endpoint-id', 'bad id': 'x', 'bad\tid': 'y' },
      },
    }));
    expect(parsed.endpoints.get('provider-zeta')!.modelMap).toEqual({ 'good-id': 'endpoint-id' });
    expect(parsed.warning).toContain('provider ids: provider-zeta');
  });

  it('rejects model-map values with whitespace, controls or an oversized id', () => {
    const parsed = parseOpenAICompatSessionEndpoints(JSON.stringify({
      'provider-zeta': {
        baseUrl: 'https://p.example/v1',
        modelMap: {
          'good-key': 'good-value',
          'space-key': 'bad value',
          'tab-key': 'bad\tvalue',
          'long-key': 'x'.repeat(MAX_MODEL_ID_LENGTH + 1),
          ['k'.repeat(MAX_MODEL_ID_LENGTH + 1)]: 'value',
          'long-key-name': 'short',
        },
      },
    }));
    expect(parsed.endpoints.get('provider-zeta')!.modelMap).toEqual({
      'good-key': 'good-value',
      'long-key-name': 'short',
    });
    expect(parsed.warning).toContain('provider ids: provider-zeta');
    // The warning names the provider only, never a rejected value.
    expect(parsed.warning).not.toContain('bad value');
  });

  it('masks userinfo when a URL is used as a provider id', () => {
    const parsed = parseOpenAICompatSessionEndpoints(JSON.stringify({
      'https://user:pass@example.com/v1': {},
    }));
    expect(parsed.endpoints.size).toBe(0);
    expect(parsed.warning).toContain('https://***@example.com/v1');
    expect(parsed.warning).not.toContain('user:pass');
    expect(parsed.warning).not.toContain('pass');
  });

  it('keeps a provider id with a control character escaped on one line', () => {
    const parsed = parseOpenAICompatSessionEndpoints(JSON.stringify({
      'bad\nid': { baseUrl: 'https://x.example/v1' },
    }));
    expect(parsed.endpoints.size).toBe(0);
    expect(parsed.warning).toContain('bad\\nid');
    expect(parsed.warning).not.toContain('bad\nid');
  });

  it('keeps the first provider id after trim and reports the duplicate', () => {
    const parsed = parseOpenAICompatSessionEndpoints(JSON.stringify({
      ' p ': { baseUrl: 'https://first.example/v1' },
      p: { baseUrl: 'https://second.example/v1' },
    }));
    expect([...parsed.endpoints.keys()]).toEqual(['p']);
    expect(parsed.endpoints.get('p')).toEqual({ baseUrl: 'https://first.example/v1' });
    expect(parsed.warning).toContain('ignored invalid entries for provider ids: p');
  });

  it('reports the providers dropped by the cap', () => {
    const many = Object.fromEntries(Array.from({ length: MAX_SESSION_ENDPOINTS + 2 }, (_, i) => [
      `p${i}`, { baseUrl: `https://p${i}.example/v1` },
    ]));
    const parsed = parseOpenAICompatSessionEndpoints(JSON.stringify(many));
    expect(parsed.endpoints.size).toBe(MAX_SESSION_ENDPOINTS);
    expect(parsed.warning).toContain(`over the cap of ${MAX_SESSION_ENDPOINTS} providers`);
    expect(parsed.warning).toContain('provider ids: p32, p33');
  });

  it('bounds the provider ids named in the aggregated warning', () => {
    const many = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`bad-${i}`, {}]));
    const parsed = parseOpenAICompatSessionEndpoints(JSON.stringify(many));
    expect(parsed.endpoints.size).toBe(0);
    expect(parsed.warning).toContain('provider ids: bad-0,');
    expect(parsed.warning).toContain('and 30 more');
    expect(parsed.warning).not.toContain('bad-20');
    expect(parsed.warning).not.toContain('bad-49');
  });

  it('keeps a __proto__ model-map id as data', () => {
    const parsed = parseOpenAICompatSessionEndpoints(
      '{"p":{"baseUrl":"https://p.example/v1","modelMap":{"__proto__":"proto-model","good":"mapped"}}}',
    );
    const map = parsed.endpoints.get('p')!.modelMap!;
    expect(Object.getPrototypeOf(map)).toBe(Object.prototype);
    expect(Object.hasOwn(map, '__proto__')).toBe(true);
    expect(map['__proto__']).toBe('proto-model');
    expect(map.good).toBe('mapped');
    expect(parsed.warning).toBeUndefined();
  });

  it('keeps the first model-map id after trim and reports the duplicate', () => {
    const parsed = parseOpenAICompatSessionEndpoints(JSON.stringify({
      'provider-zeta': {
        baseUrl: 'https://p.example/v1',
        modelMap: { ' model-a ': 'first', 'model-a': 'second' },
      },
    }));
    expect(parsed.endpoints.get('provider-zeta')!.modelMap).toEqual({ 'model-a': 'first' });
    expect(parsed.warning).toContain('unusable model-map entries for provider ids: provider-zeta');
  });

  it('caps providers and per-provider model maps', () => {
    const many = Object.fromEntries(Array.from({ length: MAX_SESSION_ENDPOINTS + 1 }, (_, i) => [
      `p${i}`, { baseUrl: `https://p${i}.example/v1` },
    ]));
    expect(parseOpenAICompatSessionEndpoints(JSON.stringify(many)).endpoints.size).toBe(MAX_SESSION_ENDPOINTS);
    const manyMap = Object.fromEntries(Array.from({ length: MAX_SESSION_MODEL_MAP_ENTRIES + 1 }, (_, i) => [`m${i}`, `e${i}`]));
    const capped = parseOpenAICompatSessionEndpoints(JSON.stringify({
      p: { baseUrl: 'https://p.example/v1', modelMap: manyMap },
    })).endpoints.get('p')!.modelMap!;
    expect(Object.keys(capped)).toHaveLength(MAX_SESSION_MODEL_MAP_ENTRIES);
  });

  it('treats an empty baseUrl as absent when a profile is named', () => {
    const parsed = parseOpenAICompatSessionEndpoints(JSON.stringify({
      vendor: { baseUrl: '', profile: 'vendor-profile' },
      empty: { baseUrl: '' },
    }));
    expect(parsed.endpoints.get('vendor')).toEqual({ profile: 'vendor-profile' });
    expect(parsed.endpoints.has('empty')).toBe(false);
    expect(parsed.warning).toBeDefined();
  });

  it.each([
    ['https://user:pass@host/v1', 'https://***@host/v1'],
    // A password may itself contain `@`: masking only to the first one would
    // leave the rest of the secret in the line.
    ['https://user:p@ss@host/v1', 'https://***@host/v1'],
    ['//user:pass@host', '//***@host'],
    ['user:pass@ss@host', '***@host'],
    // An `@` in the path, query, or fragment is not userinfo (RFC 3986 §3.2).
    ['https://host/v1/@me', 'https://host/v1/@me'],
    ['https://host/v1', 'https://host/v1'],
    ['https://host?email=a@b.com', 'https://host?email=a@b.com'],
    ['https://host#sec@2', 'https://host#sec@2'],
    ['https://user:pass@host?email=a@b.com', 'https://***@host?email=a@b.com'],
    ['https://user:p@ss@host#sec@2', 'https://***@host#sec@2'],
    ['//host?email=a@b.com', '//host?email=a@b.com'],
    ['user:pass@host?email=a@b.com', '***@host?email=a@b.com'],
    ['host?email=a@b.com', 'host?email=a@b.com'],
    ['https://?email=a@b.com', 'https://?email=a@b.com'],
    ['?email=a@b.com', '?email=a@b.com'],
    ['#@top', '#@top'],
  ])('redacts userinfo in %s', (id, expected) => {
    expect(redactUserinfo(id)).toBe(expected);
  });

  it('preserves host and query/fragment `@` when masking userinfo in warnings', () => {
    const parsed = parseOpenAICompatSessionEndpoints(JSON.stringify({
      'https://user:pass@example.com?email=a@b.com': {},
      'https://example.com#sec@2': {},
    }));
    expect(parsed.endpoints.size).toBe(0);
    expect(parsed.warning).toContain('https://***@example.com?email=a@b.com');
    expect(parsed.warning).toContain('https://example.com#sec@2');
    expect(parsed.warning).not.toContain('user:pass');
  });
});
