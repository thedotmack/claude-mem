import { getRedactionConfig, redactJsonStrings, redactSensitive, type RedactionConfig } from '../../utils/redaction.js';

const MAX_DIAGNOSTIC_CHARS = 1024 * 1024;
const BUDGET_MARKER = "<redacted type='diagnostic_budget'/>";
const WHOLE_REDACTION_MARKER = /^<redacted type='[^']+'\/>$/;
const KEY_PROBES = {
  cookie: 'aaaa',
  awsSecret: '0'.repeat(40),
  awsSession: '0'.repeat(100),
  generic: 'a'.repeat(40),
  bearer: 'Bearer aaaaaaaa',
  basic: 'Basic aaaaaaaa',
} as const;

function countUnquotedColons(jsonText: string): number {
  let count = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < jsonText.length; i++) {
    const ch = jsonText.charCodeAt(i);
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === 92) escaped = true; // '\'
      else if (ch === 34) inString = false; // '"'
    } else if (ch === 34) {
      inString = true;
    } else if (ch === 58) {
      count++; // ':'
    }
  }
  return count;
}

function mayBeJsonContainerOrString(input: string): boolean {
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    if (ch === 32 || ch === 9 || ch === 10 || ch === 13) continue;
    return ch === 123 || ch === 91 || ch === 34; // '{', '[', '"'
  }
  return false;
}

type KeyRuleFamily = 'cookie' | 'auth' | 'aws_secret_key' | 'aws_session_token' | 'generic_password' | 'generic_token' | 'none';

/** Rejected input is untrusted at every level, including JSON encoded inside JSON strings. */
export function redactSyncDiagnostic<T>(value: T, config: RedactionConfig = getRedactionConfig()): T {
  if (!config.enabled) return value;
  let remainingNodes = 50_000;
  // Built-in keyed rules never read customPatterns, and pure a/0 probes never
  // match any built-in value regex. Isolate probing from customPatterns and
  // logMatches so user regexes cannot mask keyed rules or emit probe logs.
  const probeConfig: RedactionConfig = { ...config, customPatterns: [], logMatches: false };
  const keyFamilyCache = new Map<string, KeyRuleFamily>();
  const keyFamily = (key: string): KeyRuleFamily => {
    const lower = key.toLowerCase();
    const cached = keyFamilyCache.get(lower);
    if (cached !== undefined) return cached;
    let family: KeyRuleFamily = 'none';
    if (redactJsonStrings({ [key]: KEY_PROBES.cookie }, probeConfig)[key] !== KEY_PROBES.cookie) {
      family = 'cookie';
    } else if (redactJsonStrings({ [key]: KEY_PROBES.awsSecret }, probeConfig)[key] !== KEY_PROBES.awsSecret) {
      family = 'aws_secret_key';
    } else if (redactJsonStrings({ [key]: KEY_PROBES.awsSession }, probeConfig)[key] !== KEY_PROBES.awsSession) {
      family = 'aws_session_token';
    } else if (probeConfig.genericEnabled) {
      const genericHit = redactJsonStrings({ [key]: KEY_PROBES.generic }, probeConfig)[key];
      if (genericHit !== KEY_PROBES.generic) {
        family = genericHit.includes('generic_password') ? 'generic_password' : 'generic_token';
      } else if (
        redactJsonStrings({ [key]: KEY_PROBES.bearer }, probeConfig)[key] !== KEY_PROBES.bearer
        || redactJsonStrings({ [key]: KEY_PROBES.basic }, probeConfig)[key] !== KEY_PROBES.basic
      ) {
        family = 'auth';
      }
    }
    keyFamilyCache.set(lower, family);
    return family;
  };
  const text = (input: string, keys: readonly string[] = []): string => {
    for (const key of keys) {
      if (keyFamily(key) === 'cookie') {
        const redacted = redactJsonStrings({ [key]: input }, config)[key];
        if (redacted !== input) return redacted;
        break;
      }
    }
    const base = redactSensitive(input, config).redacted;
    if (!keys.length || WHOLE_REDACTION_MARKER.test(base)) return base;
    let current = base;
    const seenFamilies = new Set<KeyRuleFamily>();
    const wholeValueKeys: string[] = [];
    for (const key of keys) {
      const family = keyFamily(key);
      if (family === 'none' || family === 'cookie' || seenFamilies.has(family)) continue;
      seenFamilies.add(family);
      if (family !== 'auth') wholeValueKeys.push(key);
      current = redactJsonStrings({ [key]: current }, config)[key];
      if (WHOLE_REDACTION_MARKER.test(current)) return current;
    }
    if (current !== base || base === input || !wholeValueKeys.length) return current;
    // Inline vendor matches inside a whole-value keyed secret (e.g. an AKIA
    // prefix inside a 40-char SecretAccessKey) alter its shape before keyed
    // rules run; test a character-class-preserving probe against probeConfig
    // to detect whole-value keyed matches without duplicating redaction.ts rules.
    const shapeProbe = input.replace(/[A-Za-z]/g, 'a').replace(/[0-9]/g, '0');
    for (const key of wholeValueKeys) {
      const whole = redactJsonStrings({ [key]: shapeProbe }, probeConfig)[key];
      if (WHOLE_REDACTION_MARKER.test(whole)) return whole;
    }
    return current;
  };
  const walk = (input: unknown, depth: number, keys: readonly string[] = []): unknown => {
    if (depth > 32 || --remainingNodes < 0) return BUDGET_MARKER;
    if (typeof input === 'string') {
      if (input.length > MAX_DIAGNOSTIC_CHARS) return text(input, keys);
      // Preserve unchanged bytes for safe retryable bodies. Parsing nested
      // body/fields strings first also lets keyed secret rules inspect them.
      if (mayBeJsonContainerOrString(input)) {
        try {
          const parsed: unknown = JSON.parse(input);
          if (parsed !== null && (typeof parsed === 'object' || typeof parsed === 'string')) {
            // Encoding and wrapper objects do not remove a credential field's
            // meaning. Keep its ancestor keys alongside each nested field name.
            const before = JSON.stringify(parsed);
            const sanitized = walk(parsed, depth + 1, keys);
            const serialized = JSON.stringify(sanitized);
            if (serialized !== before || countUnquotedColons(input) !== countUnquotedColons(before)) {
              return serialized;
            }
          }
        } catch { /* Malformed input is still redacted as plain diagnostic text. */ }
      }
      return text(input, keys);
    }
    if (Array.isArray(input)) return input.length > remainingNodes ? BUDGET_MARKER : input.map(item => walk(item, depth + 1, keys));
    if (input && typeof input === 'object') {
      const entries = Object.entries(input);
      if (entries.length * 2 > remainingNodes) return BUDGET_MARKER;
      return Object.fromEntries(entries.map(([name, item]) => [
        walk(name, depth + 1, keys) as string,
        walk(item, depth + 1, keys.includes(name) ? keys : [name, ...keys]),
      ]));
    }
    return input;
  };
  return walk(value, 0) as T;
}
