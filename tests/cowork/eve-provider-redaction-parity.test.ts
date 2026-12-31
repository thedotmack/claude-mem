// The eve provider (integrations/eve/provider/src/index.ts) keeps its own copy
// of the Cowork shim's secret redaction (cowork/scripts/cmem-hook.mjs), because
// it cannot import the worker's src/utils/redaction.ts (see the comment there).
// cmem-hook-redaction-parity.test.ts holds Cowork to the worker; this test
// holds the eve copy to Cowork, so a pattern added to one and not the other
// fails here instead of letting that key shape reach cmem.ai from eve. The
// same holds for its copy of Cowork's <private> and system tag stripping.
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '../..');
const COWORK = join(ROOT, 'cowork/scripts/cmem-hook.mjs');
const EVE = join(ROOT, 'integrations/eve/provider/src/index.ts');

interface Redaction {
  REDACTED: string;
  SECRET_PATTERNS: RegExp[];
  KEYVALUE_RE: RegExp;
  COOKIE_RE: RegExp;
  URI_RE: RegExp;
  redactSecrets: (text: string) => string;
}

// Each copy's redaction block runs from `const REDACTED` through the end of
// `function redactSecrets`. Types are stripped, then the block is evaluated so
// the comparison is of the real RegExp values, not of comments or formatting.
function loadRedaction(file: string): Redaction {
  const source = readFileSync(file, 'utf8');
  const start = source.indexOf('const REDACTED =');
  const fnStart = source.indexOf('function redactSecrets(', start);
  const end = source.indexOf('\n}\n', fnStart);
  if (start === -1 || fnStart === -1 || end === -1) throw new Error(`redaction block not found in ${file}`);
  const block = new Bun.Transpiler({ loader: 'ts' }).transformSync(source.slice(start, end + 2));
  return new Function(`${block}\nreturn { REDACTED, SECRET_PATTERNS, KEYVALUE_RE, COOKIE_RE, URI_RE, redactSecrets };`)() as Redaction;
}

const shape = (pattern: RegExp) => ({ source: pattern.source, flags: pattern.flags });

const rep = (char: string, count: number) => char.repeat(count);
// One input per redaction step: secret patterns, URI credentials, cookie and
// authorization headers, key=value assignments, and webhook URLs.
const SAMPLES = [
  'printed: sk_live_' + rep('S', 24),
  'printed:\\nghp_' + rep('G', 36),
  'GITHUB_TOKEN=\x1b[01;31m\x1b[Kghp_\x1b[m\x1b[K' + rep('G', 36) + '\nDB_\x1b[01;31mPASSWORD\x1b[m=hunter2',
  'colored: \x1b[32mghp_' + rep('G', 36) + '\x1b[0m and \\u001b[01;31m\\u001b[Kghp_\\u001b[m\\u001b[K' + rep('G', 36),
  '-----BEGIN RSA PRIVATE KEY-----\nMIIEbody\n-----END RSA PRIVATE KEY-----',
  'DATABASE_URL=postgres://app:hunter2@db.internal:5432/prod',
  'Cookie: sessionid=abc123def456ghi789',
  'curl -H "Authorization: Bearer ' + rep('t', 24) + '" https://api.example.com',
  'api_key=zq81-not-a-vendor-shape; password: two words',
  'https://hooks.slack.com/services/T0000000/B0000000/' + rep('K', 24),
  'https://discord.com/api/webhooks/12345678901234567/' + rep('C', 60),
  'cmem_' + rep('M', 32) + ' and cm_pro_' + rep('m', 16),
  'plain text with src/a.ts and ssh://git@github.com stays as it is',
];

describe('eve provider redaction matches the Cowork shim', () => {
  const cowork = loadRedaction(COWORK);
  const eve = loadRedaction(EVE);

  it('uses the same marker', () => {
    expect(eve.REDACTED).toBe(cowork.REDACTED);
  });

  it('has the same secret patterns, in the same order', () => {
    expect(eve.SECRET_PATTERNS.length).toBeGreaterThan(30);
    expect(eve.SECRET_PATTERNS.map(shape)).toEqual(cowork.SECRET_PATTERNS.map(shape));
  });

  it('has the same key=value, header and URI credential patterns', () => {
    expect(shape(eve.KEYVALUE_RE)).toEqual(shape(cowork.KEYVALUE_RE));
    expect(shape(eve.COOKIE_RE)).toEqual(shape(cowork.COOKIE_RE));
    expect(shape(eve.URI_RE)).toEqual(shape(cowork.URI_RE));
  });

  for (const sample of SAMPLES) {
    it(`redacts the same way: ${sample.slice(0, 40)}`, () => {
      expect(eve.redactSecrets(sample)).toBe(cowork.redactSecrets(sample));
    });
  }
});

interface PrivacyStripping {
  STRIP_TAGS_RE: RegExp;
  stripPrivacyRegions: (text: string) => string;
}

// Each copy's tag stripping runs from `const STRIP_TAGS_RE` through the end of
// `function stripPrivacyRegions`, evaluated the same way as the redaction block.
function loadPrivacyStripping(file: string): PrivacyStripping {
  const source = readFileSync(file, 'utf8');
  const start = source.indexOf('const STRIP_TAGS_RE =');
  const fnStart = source.indexOf('function stripPrivacyRegions(', start);
  const end = source.indexOf('\n}\n', fnStart);
  if (start === -1 || fnStart === -1 || end === -1) throw new Error(`privacy stripping block not found in ${file}`);
  const block = new Bun.Transpiler({ loader: 'ts' }).transformSync(source.slice(start, end + 2));
  return new Function(`${block}\nreturn { STRIP_TAGS_RE, stripPrivacyRegions };`)() as PrivacyStripping;
}

// A region holding another one, or overlapping one, goes whole: [input, what is kept].
const NESTED_PRIVACY_SAMPLES: Array<[string, string]> = [
  ['keep <private>drop <private>this</private> too</private> keep', 'keep  keep'],
  ['keep &lt;private&gt;drop &lt;private&gt;this&lt;/private&gt; too&lt;/private&gt; keep', 'keep  keep'],
  ['a<system-reminder>x<private>y</system-reminder>z</private>b', 'ab'],
  ['a <private> left open, <private>drop</private> keep', 'a  keep'],
  ['keep <private>drop <private-note>this</private-note> too</private > keep', 'keep  keep'],
  // As in tag-stripping.ts, a closing tag has no attributes, so this one ends nothing.
  ['keep <private>drop</private x> too</private> keep', 'keep  keep'],
];

// Tag names count in any case, as in tag-stripping.ts: [input, what is kept].
const CASE_PRIVACY_SAMPLES: Array<[string, string]> = [
  ['keep <PRIVATE>drop</PRIVATE> keep', 'keep  keep'],
  ['keep <Private>drop</Private> keep', 'keep  keep'],
  ['keep <PRIVATE>drop</private> keep', 'keep  keep'],
  ['a<System-Reminder>drop</SYSTEM-REMINDER>b', 'ab'],
  ['an unclosed <Private> region stays', 'an unclosed <Private> region stays'],
];

// One input per stripped form: each tag in the list, attributes, multiline
// regions, the HTML-escaped <private> form, an unclosed region (left for the
// server, in both copies), and plain text.
const PRIVACY_SAMPLES = [
  'keep <private>drop this</private> keep',
  'keep <private reason="x">drop\nacross lines</private> keep',
  '<claude-mem-context source="cmem.ai">old memory</claude-mem-context>after',
  'a<system_instruction>x</system_instruction>b<system-instruction>y</system-instruction>c',
  'a<persisted-output>x</persisted-output>b<system-reminder>y</system-reminder>c',
  'escaped &lt;private&gt;drop&lt;/private&gt; and &LT;PRIVATE&GT;drop too&LT;/PRIVATE&GT; kept',
  '{"note":"<private>in json</private>","path":"a.ts"}',
  ...NESTED_PRIVACY_SAMPLES.map(([text]) => text),
  ...CASE_PRIVACY_SAMPLES.map(([text]) => text),
  'an unclosed <private> region stays for the server',
  'plain text with <b>html</b> and src/a.ts stays as it is',
];

describe('eve provider privacy tag stripping matches the Cowork shim', () => {
  const cowork = loadPrivacyStripping(COWORK);
  const eve = loadPrivacyStripping(EVE);

  it('has the same tag pattern', () => {
    expect(shape(eve.STRIP_TAGS_RE)).toEqual(shape(cowork.STRIP_TAGS_RE));
  });

  for (const sample of PRIVACY_SAMPLES) {
    it(`strips the same way: ${sample.slice(0, 40)}`, () => {
      expect(eve.stripPrivacyRegions(sample)).toBe(cowork.stripPrivacyRegions(sample));
    });
  }

  for (const [text, kept] of NESTED_PRIVACY_SAMPLES) {
    it(`strips the whole region: ${text.slice(0, 60)}`, () => {
      expect(cowork.stripPrivacyRegions(text)).toBe(kept);
    });
  }

  for (const [text, kept] of CASE_PRIVACY_SAMPLES) {
    it(`strips a tag name in any case, in both copies: ${text}`, () => {
      expect(cowork.stripPrivacyRegions(text)).toBe(kept);
      expect(eve.stripPrivacyRegions(text)).toBe(kept);
    });
  }

  it.each(['removeTagRegions', 'stripPrivacyRegions'])('strips with the same %s body, not just on these samples', name => {
    const body = (file: string) => {
      const source = readFileSync(file, 'utf8');
      const fnStart = source.indexOf(`function ${name}(`);
      return source
        .slice(source.indexOf('{', fnStart), source.indexOf('\n}\n', fnStart))
        .replace(/\s+/g, ' ')
        .replaceAll('"', "'");
    };
    expect(body(EVE)).toBe(body(COWORK));
  });
});
