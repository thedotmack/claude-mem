import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GbrainRunRequest, GbrainRunResult } from '../../src/services/integrations/GbrainExporter.js';
import { SettingsDefaultsManager, type SettingsDefaults } from '../../src/shared/SettingsDefaultsManager.js';
import {
  GBRAIN_LIST_PAGE_SIZE,
  GbrainNotInstalledError,
  GbrainSource,
  exportPrefixFromSetting,
  isOwnExportSlug,
  parseListRows,
  parsePage,
} from '../../src/integrations/gbrain-import/gbrain-source.js';
import { planImport, runImport } from '../../src/integrations/gbrain-import/importer.js';
import { PAGE_TEXT_MAX_CHARS, TRUNCATED_MARKER, formatPageText, isEmptyPage } from '../../src/integrations/gbrain-import/page-text.js';
import { _resetRedactionConfigCache } from '../../src/utils/redaction.js';
import { emptyImportState, gbrainImportStatePath, isNewOrChanged, readImportState, writeImportState } from '../../src/integrations/gbrain-import/state.js';
import { GbrainWorkerSink, PLATFORM_SOURCE, TOOL_NAME, type GbrainWorkerSinkOptions } from '../../src/integrations/gbrain-import/worker-sink.js';
import { WorkerUnavailableError, type GbrainListedPage, type GbrainPage } from '../../src/integrations/gbrain-import/types.js';
import { DEFAULT_APPLY_LIMIT, parseGbrainImportArgs, runGbrainImport } from '../../src/npx-cli/commands/gbrain.js';

const silent = { info: () => {}, warn: () => {} };

/** Code points that are a half of a surrogate pair: Array.from keeps a valid pair whole, a lone one single. */
function loneSurrogates(text: string): string[] {
  return Array.from(text).filter(ch => ch.length === 1 && ch >= '\ud800' && ch <= '\udfff');
}

interface FakePage {
  slug: string;
  type?: string;
  title?: string;
  updated: string;
  compiled_truth?: string;
  timeline?: string;
  revision?: number;
}

function ok(value: unknown): GbrainRunResult {
  return { exitCode: 0, stdout: JSON.stringify(value), stderr: '' };
}

/** A fake gbrain: `list` pages by keyset over `pages` (sorted by updated, slug), `get` returns one page. */
function fakeGbrain(pages: FakePage[]) {
  const calls: GbrainRunRequest[] = [];
  const sorted = [...pages].sort((a, b) => a.updated.localeCompare(b.updated) || a.slug.localeCompare(b.slug));
  const flag = (args: string[], name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const run = async (request: GbrainRunRequest): Promise<GbrainRunResult> => {
    calls.push(request);
    const [command] = request.args;
    if (command === 'list') {
      const limit = Number(flag(request.args, '--limit'));
      const after = flag(request.args, '--updated-after');
      const afterSlug = flag(request.args, '--updated-after-slug');
      const type = flag(request.args, '--type');
      const rows = sorted
        .filter(page => !type || page.type === type)
        .filter(page => !after || page.updated > after || (page.updated === after && page.slug > (afterSlug ?? '')))
        .slice(0, limit)
        .map(page => ({ slug: page.slug, source_id: 'default', type: page.type ?? 'note', title: page.title ?? page.slug, updated_at: page.updated.slice(0, 23) + 'Z', updated_at_iso: page.updated }));
      return ok(rows);
    }
    if (command === 'get') {
      const page = pages.find(candidate => candidate.slug === request.args[1]);
      if (!page) return { exitCode: 1, stdout: JSON.stringify({ error: 'page_not_found', message: 'Page not found' }), stderr: '' };
      return ok({
        slug: page.slug, type: page.type ?? 'note', title: page.title ?? page.slug,
        compiled_truth: page.compiled_truth ?? `About ${page.slug}.`, timeline: page.timeline ?? '',
        frontmatter: { status: 'active' }, tags: ['t1'], revision: page.revision ?? 1, updated_at: page.updated,
      });
    }
    return { exitCode: 2, stdout: '', stderr: 'unknown command' };
  };
  return { run, calls };
}

function stamp(n: number): string {
  return `2026-12-0${Math.floor(n / 10) + 1}T10:00:${String(n % 60).padStart(2, '0')}.000123Z`;
}

function listedPage(slug: string, updated = stamp(1)): GbrainListedPage {
  return { slug, type: 'person', title: slug, updated, updatedAtIso: updated };
}

function page(slug: string, overrides: Partial<GbrainPage> = {}): GbrainPage {
  return { slug, type: 'person', title: slug, compiledTruth: `${slug} is head of partnerships at Acme.`, timeline: '', frontmatter: {}, tags: [], revision: 3, ...overrides };
}

/** A fake worker: records every call; observations answer `queued` unless `observation` says otherwise. */
function fakeWorker(options: {
  observation?: (body: Record<string, unknown>, n: number) => unknown;
  init?: unknown;
  depths?: number[];
} = {}) {
  const posts: Array<{ route: string; body: Record<string, unknown> }> = [];
  const gets: string[] = [];
  let observations = 0;
  const depths = [...(options.depths ?? [])];
  const post = async (route: string, body: unknown) => {
    posts.push({ route, body: body as Record<string, unknown> });
    if (route === '/api/sessions/init') return options.init ?? { sessionDbId: 1, promptNumber: 1, skipped: false, status: 'initialized' };
    if (route === '/api/sessions/observations') {
      observations += 1;
      return options.observation ? options.observation(body as Record<string, unknown>, observations) : { status: 'queued' };
    }
    return { status: 'accepted' };
  };
  const get = async (route: string) => {
    gets.push(route);
    return { isProcessing: false, queueDepth: depths.length > 0 ? depths.shift() : 0 };
  };
  return { post, get, posts, gets };
}

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'gbrain-import-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('GbrainSource', () => {
  it('pages gbrain list by keyset until a short page', async () => {
    const pages = Array.from({ length: 5 }, (_, i) => ({ slug: `people/p${i}`, updated: stamp(i) }));
    const gbrain = fakeGbrain(pages);
    const source = new GbrainSource({ bin: 'gbrain', run: gbrain.run, pageSize: 2 });
    // The filters pass through to gbrain; no fake page has type person, so nothing comes back.
    expect(await source.listAll({ type: 'person', slugPrefix: 'people/' })).toEqual([]);
    const all = await new GbrainSource({ bin: 'gbrain', run: gbrain.run, pageSize: 2 }).listAll();
    expect(all.map(row => row.slug)).toEqual(pages.map(row => row.slug));
    const lists = gbrain.calls.filter(call => call.args[0] === 'list').slice(1);
    // Each next page starts after the second-to-last key, so the final row is listed twice and dropped once.
    expect(lists.map(call => call.args)).toEqual([
      ['list', '--json', '--sort', 'updated_asc', '--limit', '2'],
      ['list', '--json', '--sort', 'updated_asc', '--limit', '2', '--updated-after', stamp(0), '--updated-after-slug', 'people/p0'],
      ['list', '--json', '--sort', 'updated_asc', '--limit', '2', '--updated-after', stamp(1), '--updated-after-slug', 'people/p1'],
      ['list', '--json', '--sort', 'updated_asc', '--limit', '2', '--updated-after', stamp(2), '--updated-after-slug', 'people/p2'],
      ['list', '--json', '--sort', 'updated_asc', '--limit', '2', '--updated-after', stamp(3), '--updated-after-slug', 'people/p3'],
    ]);
    expect(gbrain.calls[0].args).toEqual(['list', '--json', '--sort', 'updated_asc', '--limit', '2', '--type', 'person', '--slug-prefix', 'people/']);
    expect(gbrain.calls.every(call => call.bin === 'gbrain' && call.stdin === '')).toBe(true);
  });

  it('keeps going past a full page and stops at an exact multiple with one empty call', async () => {
    const gbrain = fakeGbrain(Array.from({ length: 4 }, (_, i) => ({ slug: `p${i}`, updated: stamp(i) })));
    const all = await new GbrainSource({ bin: 'gbrain', run: gbrain.run, pageSize: 2 }).listAll();
    expect(all).toHaveLength(4);
    // p0p1, p1p2, p2p3, then p3 alone.
    expect(gbrain.calls).toHaveLength(4);
  });

  it('stops instead of listing forever when gbrain does not move past the cursor', async () => {
    const stuck = async (): Promise<GbrainRunResult> => ok([{ slug: 'a', updated_at_iso: stamp(1) }, { slug: 'b', updated_at_iso: stamp(1) }]);
    await expect(new GbrainSource({ bin: 'gbrain', run: stuck, pageSize: 2 }).listAll()).rejects.toThrow('did not move past');
    // A gbrain that alternates between two full pages it already returned also ends.
    let n = 0;
    const cycling = async (): Promise<GbrainRunResult> => {
      n += 1;
      return ok(n % 2 === 1
        ? [{ slug: 'a', updated_at_iso: stamp(1) }, { slug: 'b', updated_at_iso: stamp(2) }]
        : [{ slug: 'b', updated_at_iso: stamp(2) }, { slug: 'a', updated_at_iso: stamp(1) }]);
    };
    await expect(new GbrainSource({ bin: 'gbrain', run: cycling, pageSize: 2 }).listAll()).rejects.toThrow('already listed');
    expect(n).toBe(2);
  });

  it('lists a page from a second source that ties with the last row of a full page', async () => {
    // gbrain's cursor is (update time, slug) with no source: a row after the cursor key is excluded even from another source.
    const rows = [
      { slug: 'a', source_id: 'default', updated_at_iso: stamp(1) },
      { slug: 'shared', source_id: 'default', updated_at_iso: stamp(2) },
      { slug: 'shared', source_id: 'work', updated_at_iso: stamp(2) },
      { slug: 'z', source_id: 'default', updated_at_iso: stamp(3) },
    ];
    const run = async (request: GbrainRunRequest): Promise<GbrainRunResult> => {
      const args = request.args;
      const at = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
      const after = at('--updated-after');
      const afterSlug = at('--updated-after-slug') ?? '';
      return ok(rows
        .filter(row => !after || row.updated_at_iso > after || (row.updated_at_iso === after && row.slug > afterSlug))
        .slice(0, Number(at('--limit'))));
    };
    const all = await new GbrainSource({ bin: 'gbrain', run, pageSize: 2 }).listAll();
    expect(all.map(row => `${row.sourceId}:${row.slug}`)).toEqual(['default:a', 'default:shared', 'work:shared', 'default:z']);
  });

  it('pages at most 100 rows, the cap gbrain applies to a remote brain', () => {
    expect(GBRAIN_LIST_PAGE_SIZE).toBeLessThanOrEqual(100);
    expect(new GbrainSource({ bin: 'gbrain' }).listArgs({})).toContain(String(GBRAIN_LIST_PAGE_SIZE));
  });

  it('keeps the same slug in two sources apart and reads each from its own source', async () => {
    const calls: string[][] = [];
    const run = async (request: GbrainRunRequest): Promise<GbrainRunResult> => {
      calls.push(request.args);
      if (request.args[0] === 'list') {
        return ok([
          { slug: 'people/jane', source_id: 'work', updated_at_iso: stamp(1) },
          { slug: 'people/jane', source_id: 'home', updated_at_iso: stamp(1) },
          { slug: 'people/bad-source', source_id: 'Not Valid', updated_at_iso: stamp(2) },
        ]);
      }
      const sourceId = request.args[request.args.indexOf('--source-id') + 1];
      return ok({ slug: request.args[1], compiled_truth: `Jane, from ${sourceId}.`, timeline: '', revision: 1 });
    };
    const source = new GbrainSource({ bin: 'gbrain', run });
    const listed = await source.listAll();
    expect(listed.map(row => [row.sourceId, row.slug])).toEqual([['work', 'people/jane'], ['home', 'people/jane'], [undefined, 'people/bad-source']]);
    const worker = fakeWorker();
    const result = await runImport(listed, {
      source, sink: new GbrainWorkerSink({ post: worker.post, get: worker.get, project: 'gbrain', runId: 'r', log: silent, sleep: async () => {} }),
      state: emptyImportState(), statePath: join(dir, 's.json'), exportPrefix: 'claude-mem', limit: 10, log: silent,
    });
    expect(Object.keys(result.state.pages)).toEqual(['work:people/jane', 'home:people/jane', 'people/bad-source']);
    expect(calls.filter(args => args[0] === 'get')).toEqual([
      ['get', 'people/jane', '--json', '--source-id', 'work'],
      ['get', 'people/jane', '--json', '--source-id', 'home'],
      ['get', 'people/bad-source', '--json'],
    ]);
    const observations = worker.posts.filter(call => call.route === '/api/sessions/observations');
    expect(new Set(observations.map(call => call.body.tool_use_id)).size).toBe(3);
    expect(observations[0].body.tool_input).toMatchObject({ slug: 'people/jane', source_id: 'work' });
  });

  it('says gbrain is not installed when it cannot start', async () => {
    const missing = async (): Promise<GbrainRunResult> => ({ exitCode: null, stdout: '', stderr: '', spawnCode: 'ENOENT' });
    const error = await new GbrainSource({ bin: 'gbrain', run: missing }).listAll().catch(caught => caught);
    expect(error).toBeInstanceOf(GbrainNotInstalledError);
    expect((error as Error).message).toContain('https://github.com/garrytan/gbrain');
  });

  it('rejects output that is not the documented JSON, or that hit the output cap', async () => {
    const notJson = async (): Promise<GbrainRunResult> => ({ exitCode: 0, stdout: 'slug\ttype', stderr: '' });
    await expect(new GbrainSource({ bin: 'gbrain', run: notJson }).listAll()).rejects.toThrow('did not print JSON');
    const cut = async (): Promise<GbrainRunResult> => ({ exitCode: 0, stdout: '[', stderr: '', stdoutTruncated: true });
    await expect(new GbrainSource({ bin: 'gbrain', run: cut }).get('a')).rejects.toThrow('printed more than');
  });

  it('parses list rows and pages defensively', () => {
    const { rows, dropped } = parseListRows([
      { slug: 'a', updated_at_iso: stamp(1), title: 'A', type: 'person' },
      { slug: 'b', updated_at: '2026-12-01T10:00:00.000Z' },
      { slug: '', updated_at_iso: stamp(2) },
      { slug: 'c' },
      'junk',
    ]);
    expect(rows.map(row => [row.slug, row.updated])).toEqual([['a', stamp(1)], ['b', '2026-12-01T10:00:00.000Z']]);
    expect(dropped).toBe(3);
    expect(() => parseListRows({ pages: [] })).toThrow();
    expect(parsePage({ slug: 'a', outline: [] }, 'a')).toBeNull();
    const parsed = parsePage({ slug: 'a', title: 'A', compiled_truth: 'x', tags: ['t', 3], revision: 7, frontmatter: 'bad' }, 'a');
    expect(parsed).toMatchObject({ slug: 'a', compiledTruth: 'x', timeline: '', tags: ['t'], revision: 7, frontmatter: {} });
  });
});

describe('loop guard and change detection', () => {
  it('never imports the exporter\'s own pages', () => {
    expect(isOwnExportSlug('claude-mem', 'claude-mem')).toBe(true);
    expect(isOwnExportSlug('claude-mem/obs/abc/1', 'claude-mem')).toBe(true);
    expect(isOwnExportSlug('claude-memories/x', 'claude-mem')).toBe(false);
    expect(isOwnExportSlug('people/claude-mem', 'claude-mem')).toBe(false);
    // gbrain lowercases slugs on write, so a mixed-case prefix still matches.
    expect(isOwnExportSlug('claude-mem/obs/abc/1', 'Claude-Mem')).toBe(true);
    expect(exportPrefixFromSetting('/notes/claude-mem/')).toBe('notes/claude-mem');
    expect(exportPrefixFromSetting('bad prefix;')).toBe('claude-mem');
  });

  it('counts new, changed, unchanged and own-export pages', () => {
    const state = { version: 1 as const, pages: { 'people/a': { updated: stamp(1) }, 'people/b': { updated: stamp(1), revision: 2 } } };
    const plan = planImport([
      listedPage('people/a', stamp(1)),
      listedPage('people/b', stamp(5)),
      listedPage('people/c', stamp(6)),
      listedPage('claude-mem/obs/x/1', stamp(7)),
      listedPage('claude-mem/projects/p-1234', stamp(8)),
    ], state, 'claude-mem');
    expect(plan).toMatchObject({ listed: 5, ownExport: 2, newPages: 1, changedPages: 1, unchanged: 1 });
    expect(plan.candidates.map(row => row.slug)).toEqual(['people/b', 'people/c']);
    expect(isNewOrChanged(state, { slug: 'people/b', updated: stamp(1), revision: 3 })).toBe(true);
    expect(isNewOrChanged(state, { slug: 'people/b', updated: stamp(1), revision: 2 })).toBe(false);
  });
});

describe('page text', () => {
  it('formats the page as markdown with the slug', () => {
    const text = formatPageText(page('people/jane', { title: 'Jane Doe', tags: ['investor'], frontmatter: { company: 'Acme', secret: 'x' }, timeline: '- 2026-03-02: met' }));
    expect(text).toStartWith('# Jane Doe\n');
    expect(text).toContain('Slug: people/jane');
    expect(text).toContain('Tags: investor');
    expect(text).toContain('company: Acme');
    expect(text).not.toContain('secret');
    expect(text).toContain('## Compiled truth');
    expect(text).toContain('## Timeline');
  });

  it('caps a long page with a visible marker', () => {
    const text = formatPageText(page('big', { compiledTruth: 'x'.repeat(PAGE_TEXT_MAX_CHARS * 2) }));
    expect(text.length).toBe(PAGE_TEXT_MAX_CHARS);
    expect(text).toEndWith(TRUNCATED_MARKER);
    expect(TRUNCATED_MARKER).toContain('[truncated');
    expect(formatPageText(page('small'))).not.toContain('[truncated');
  });

  it('counts the whole page in code points and only marks overflow', () => {
    const input = page('unicode', { compiledTruth: '😀'.repeat(1000) });
    const whole = formatPageText(input, 4096);
    const points = Array.from(whole);
    expect(formatPageText(input, points.length)).toBe(whole);
    for (const max of [0, 10, 128, points.length - 1]) {
      const output = formatPageText(input, max);
      expect(output).toBe(points.slice(0, Math.max(0, max - TRUNCATED_MARKER.length)).join('') + TRUNCATED_MARKER.slice(0, max));
      expect(loneSurrogates(output)).toEqual([]);
    }
  });

  it('cuts capped fields on code points, leaving no lone surrogate', () => {
    const title = `${'a'.repeat(299)}😀tail`;
    const tag = `${'t'.repeat(79)}😀x`;
    const company = `${'c'.repeat(299)}😀z`;
    const text = formatPageText(page('people/jane', { title, tags: [tag], frontmatter: { company } }));
    // A slice at a UTF-16 code unit would keep half of the emoji, and a lone
    // surrogate makes the provider reject the whole observation request.
    expect(loneSurrogates(text)).toEqual([]);
    expect(text).toContain(`# ${'a'.repeat(299)}😀\n`);
    expect(text).toContain(`Tags: ${'t'.repeat(79)}😀`);
    expect(text).toContain(`company: ${'c'.repeat(299)}😀`);
  });

  it('strips private blocks and secrets before cutting field and page limits, and treats all-private pages as empty', () => {
    const prevGeneric = process.env.CLAUDE_MEM_REDACT_GENERIC_ENABLED;
    process.env.CLAUDE_MEM_REDACT_GENERIC_ENABLED = 'true';
    _resetRedactionConfigCache();
    try {
      const token = `ghp_${'a1B2c3D4e5F6'.repeat(3)}`;
      const password = 'plumjam-Nine9jars';
      const crossingPrivate = `<private>TOP_SECRET_TERMS ${'x'.repeat(260)}</private>`;
      const full = formatPageText(
        page('deals/acme', {
          title: `${'T'.repeat(280)} ${crossingPrivate}`,
          type: '<private>secret-type</private>',
          tags: ['<private>secret-tag</private>', `${'g'.repeat(70)} <private>tag-secret ${'y'.repeat(40)}</private>`],
          frontmatter: {
            company: `${'C'.repeat(280)} ${crossingPrivate}`,
            aliases: ['<private>hidden-alias</private>', `public-alias password: ${password}`],
          },
          compiledTruth: `Visible summary ${token} ${crossingPrivate}`,
          timeline: `- 2026-12-29: key=${token} <private>private-entry</private>`,
        }),
      );
      const cutAcrossBody = formatPageText(
        page('deals/cut', {
          title: 'Short',
          compiledTruth: `${'a'.repeat(120)} <private>BODY_SECRET_CROSSING_LIMIT ${'z'.repeat(200)}</private> ${'b'.repeat(200)}`,
        }),
        220,
      );

      for (const secret of ['TOP_SECRET_TERMS', 'secret-type', 'secret-tag', 'tag-secret', 'hidden-alias', 'private-entry', token, password, '<private>']) {
        expect(full).not.toContain(secret);
      }
      expect(full).not.toContain('Type:');
      expect(full).toContain('aliases: public-alias');
      expect(full).not.toContain('aliases: ,');
      expect(full).toContain('generic_password');
      expect(cutAcrossBody).not.toContain('BODY_SECRET_CROSSING_LIMIT');
      expect(cutAcrossBody).not.toContain('<private>');
      expect(cutAcrossBody).toEndWith(TRUNCATED_MARKER);

      expect(isEmptyPage(page('deals/private-only', {
        compiledTruth: '<private>only private truth</private>',
        timeline: '<private>only private timeline</private>',
      }))).toBe(true);
    } finally {
      if (prevGeneric === undefined) delete process.env.CLAUDE_MEM_REDACT_GENERIC_ENABLED;
      else process.env.CLAUDE_MEM_REDACT_GENERIC_ENABLED = prevGeneric;
      _resetRedactionConfigCache();
    }
  });
});

describe('state file', () => {
  it('writes atomically and privately, and reads back', () => {
    const path = join(dir, 'gbrain-import', 'state.json');
    writeImportState(path, { version: 1, pages: { a: { updated: stamp(1), revision: 2 } } });
    expect(readImportState(path, silent)).toEqual({ version: 1, pages: { a: { updated: stamp(1), revision: 2 } } });
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(dir, 'gbrain-import'))).toEqual(['state.json']);
  });

  it('moves a corrupt file aside and starts empty, but leaves it alone in a preview', () => {
    const path = join(dir, 'state.json');
    writeFileSync(path, '{not json');
    expect(readImportState(path, silent, { quarantine: false })).toEqual(emptyImportState());
    expect(existsSync(path)).toBe(true);
    expect(readImportState(path, silent)).toEqual(emptyImportState());
    expect(existsSync(path)).toBe(false);
    expect(readdirSync(dir).some(name => name.startsWith('state.json.corrupt-'))).toBe(true);
  });
});

describe('state per project and overlapping runs', () => {
  it('keeps a separate state file for each destination project', () => {
    const a = gbrainImportStatePath('gbrain', dir);
    const b = gbrainImportStatePath('work-brain', dir);
    expect(a).not.toBe(b);
    expect(a.startsWith(join(dir, 'gbrain-import'))).toBe(true);
    expect(gbrainImportStatePath('gbrain', dir)).toBe(a);
  });

  it('merges with what is on disk, so overlapping runs keep both runs\' pages', () => {
    const path = join(dir, 'gbrain-import', 'state.json');
    const start = emptyImportState();
    // Two runs read the same empty starting state, then each records its own page.
    writeImportState(path, { version: 1, pages: { ...start.pages, 'default:people/a': { updated: stamp(1) } } });
    writeImportState(path, { version: 1, pages: { ...start.pages, 'default:companies/b': { updated: stamp(2) } } });
    expect(Object.keys(readImportState(path, silent).pages).sort()).toEqual(['default:companies/b', 'default:people/a']);
  });
});

describe('runImport', () => {
  function sinkFor(worker: ReturnType<typeof fakeWorker>, extra: Partial<GbrainWorkerSinkOptions> = {}) {
    return new GbrainWorkerSink({ post: worker.post, get: worker.get, project: 'gbrain', runId: 'run1', log: silent, sleep: async () => {}, ...extra });
  }

  it('sends pages in sessions and records only queued pages', async () => {
    const pages = Array.from({ length: 5 }, (_, i) => ({ slug: `people/p${i}`, updated: stamp(i), revision: i }));
    const gbrain = fakeGbrain(pages);
    const source = new GbrainSource({ bin: 'gbrain', run: gbrain.run });
    const listed = await source.listAll();
    const worker = fakeWorker({ observation: (_body, n) => (n === 3 ? { status: 'skipped', reason: 'expired_live_capture' } : { status: 'queued' }) });
    const writes: number[] = [];
    const path = join(dir, 'state.json');
    const result = await runImport(listed, {
      source, sink: sinkFor(worker, { pagesPerSession: 2 }), state: emptyImportState(), statePath: path, exportPrefix: 'claude-mem', limit: 10, log: silent,
      writeState: (target, state) => { writes.push(Object.keys(state.pages).length); writeImportState(target, state); },
    });
    expect(result).toMatchObject({ queued: 4, skipped: 1, errors: 0, remaining: 0 });
    expect(Object.keys(result.state.pages)).toEqual(['default:people/p0', 'default:people/p1', 'default:people/p3', 'default:people/p4']);
    expect(result.state.pages['default:people/p4']).toEqual({ updated: stamp(4), revision: 4 });
    expect(writes).toEqual([1, 2, 3, 4]);
    expect(readImportState(path, silent).pages['default:people/p2']).toBeUndefined();
    expect(gbrain.calls.find(call => call.args[0] === 'get')!.args).toEqual(['get', 'people/p0', '--json', '--source-id', 'default']);

    const routes = worker.posts.map(call => [call.route, call.body.contentSessionId]);
    expect(routes).toEqual([
      ['/api/sessions/init', 'gbrain-run1-1'],
      ['/api/sessions/observations', 'gbrain-run1-1'],
      ['/api/sessions/observations', 'gbrain-run1-1'],
      ['/api/sessions/session-end', 'gbrain-run1-1'],
      ['/api/sessions/init', 'gbrain-run1-2'],
      ['/api/sessions/observations', 'gbrain-run1-2'],
      ['/api/sessions/observations', 'gbrain-run1-2'],
      ['/api/sessions/session-end', 'gbrain-run1-2'],
      ['/api/sessions/init', 'gbrain-run1-3'],
      ['/api/sessions/observations', 'gbrain-run1-3'],
      ['/api/sessions/session-end', 'gbrain-run1-3'],
    ]);
    expect(worker.posts.some(call => call.route === '/api/sessions/summarize')).toBe(false);
    const init = worker.posts[0].body;
    expect(init).toMatchObject({ project: 'gbrain', platformSource: PLATFORM_SOURCE, projectMode: 'gbrain', customTitle: 'GBrain import' });
    expect(typeof init.prompt).toBe('string');
    const observation = worker.posts[1].body;
    expect(observation).toMatchObject({ platformSource: 'gbrain', tool_name: TOOL_NAME, tool_input: { slug: 'people/p0', updated: stamp(0) } });
    expect(String(observation.tool_use_id)).toMatch(/^gbrain-[0-9a-f]{16}-[0-9a-f]{16}$/);
    expect(observation.eventOccurredAtEpochMs).toBe(Date.parse('2026-12-01T10:00:00.000Z'));
    expect(typeof observation.enqueuedAtEpochMs).toBe('number');
    expect(String(observation.tool_response)).toContain('Slug: people/p0');
    expect(worker.posts.at(-1)!.body).toMatchObject({ platformSource: 'gbrain', reason: 'import_batch_done' });
  });

  it('stops at the limit and leaves the rest for the next run', async () => {
    const gbrain = fakeGbrain(Array.from({ length: 4 }, (_, i) => ({ slug: `p${i}`, updated: stamp(i) })));
    const source = new GbrainSource({ bin: 'gbrain', run: gbrain.run });
    const worker = fakeWorker();
    const result = await runImport(await source.listAll(), {
      source, sink: sinkFor(worker), state: emptyImportState(), statePath: join(dir, 's.json'), exportPrefix: 'claude-mem', limit: 2, log: silent,
    });
    expect(result).toMatchObject({ queued: 2, remaining: 2 });
  });

  it('treats a worker error as final for that page and keeps going', async () => {
    const gbrain = fakeGbrain([{ slug: 'a', updated: stamp(1) }, { slug: 'b', updated: stamp(2) }]);
    const source = new GbrainSource({ bin: 'gbrain', run: gbrain.run });
    const worker = fakeWorker({ observation: (_body, n) => { if (n === 1) throw new Error('claude-mem /api/sessions/observations returned 500'); return { status: 'queued' }; } });
    const result = await runImport(await source.listAll(), {
      source, sink: sinkFor(worker), state: emptyImportState(), statePath: join(dir, 's.json'), exportPrefix: 'claude-mem', limit: 10, log: silent,
    });
    expect(result).toMatchObject({ queued: 1, errors: 1 });
    expect(Object.keys(result.state.pages)).toEqual(['default:b']);
    expect(worker.posts.filter(call => call.route === '/api/sessions/observations')).toHaveLength(2);
  });

  it('stops the run when the worker cannot be reached, with nothing retried', async () => {
    const gbrain = fakeGbrain(Array.from({ length: 3 }, (_, i) => ({ slug: `p${i}`, updated: stamp(i) })));
    const source = new GbrainSource({ bin: 'gbrain', run: gbrain.run });
    const worker = fakeWorker({ observation: (_body, n) => { if (n === 2) throw new WorkerUnavailableError('connection refused'); return { status: 'queued' }; } });
    const result = await runImport(await source.listAll(), {
      source, sink: sinkFor(worker), state: emptyImportState(), statePath: join(dir, 's.json'), exportPrefix: 'claude-mem', limit: 10, log: silent,
    });
    expect(result.stopped).toContain('connection refused');
    expect(result).toMatchObject({ queued: 1, remaining: 2 });
    expect(worker.posts.filter(call => call.route === '/api/sessions/observations')).toHaveLength(2);
  });

  it('sends nothing when the worker turns the session away', async () => {
    const gbrain = fakeGbrain([{ slug: 'a', updated: stamp(1) }]);
    const source = new GbrainSource({ bin: 'gbrain', run: gbrain.run });
    const worker = fakeWorker({ init: { skipped: true, reason: 'project_excluded' } });
    const result = await runImport(await source.listAll(), {
      source, sink: sinkFor(worker), state: emptyImportState(), statePath: join(dir, 's.json'), exportPrefix: 'claude-mem', limit: 10, log: silent,
    });
    expect(result.stopped).toContain('project_excluded');
    expect(result.queued).toBe(0);
    expect(worker.posts.map(call => call.route)).toEqual(['/api/sessions/init']);
  });

  it('skips empty and unreadable pages without sending them', async () => {
    const gbrain = fakeGbrain([{ slug: 'empty', updated: stamp(1), compiled_truth: '  ', timeline: '' }, { slug: 'full', updated: stamp(2) }]);
    const source = new GbrainSource({ bin: 'gbrain', run: gbrain.run });
    const listed = [...await source.listAll(), listedPage('gone', stamp(3))];
    const worker = fakeWorker();
    const result = await runImport(listed, {
      source, sink: sinkFor(worker), state: emptyImportState(), statePath: join(dir, 's.json'), exportPrefix: 'claude-mem', limit: 10, log: silent,
    });
    expect(result).toMatchObject({ queued: 1, empty: 1, unreadable: 1 });
    expect(worker.posts.filter(call => call.route === '/api/sessions/observations').map(call => (call.body.tool_input as { slug: string }).slug)).toEqual(['full']);
  });
});

describe('pacing', () => {
  it('waits while the worker queue is deep, then sends', async () => {
    let clock = 1_000;
    const sleeps: number[] = [];
    const worker = fakeWorker({ depths: [20, 12, 8] });
    const sink = new GbrainWorkerSink({
      post: worker.post, get: worker.get, project: 'gbrain', runId: 'r', log: silent, maxQueueDepth: 8, pollMs: 2_000,
      sleep: async ms => { sleeps.push(ms); clock += ms; }, now: () => clock,
    });
    expect(await sink.send(page('a'), listedPage('a'))).toEqual({ kind: 'queued' });
    expect(sleeps).toEqual([2_000, 2_000]);
    expect(worker.gets).toEqual(['/api/processing-status', '/api/processing-status', '/api/processing-status']);
    const observation = worker.posts.find(call => call.route === '/api/sessions/observations')!;
    expect(observation.body.enqueuedAtEpochMs).toBe(clock);
  });

  it('stops when the queue stays deep past the wait limit', async () => {
    let clock = 0;
    const worker = fakeWorker({ depths: Array(100).fill(50) });
    const sink = new GbrainWorkerSink({
      post: worker.post, get: worker.get, project: 'gbrain', runId: 'r', log: silent, maxQueueDepth: 8, pollMs: 1_000, maxWaitMs: 5_000,
      sleep: async ms => { clock += ms; }, now: () => clock,
    });
    await expect(sink.send(page('a'), listedPage('a'))).rejects.toThrow('still had 50');
    expect(worker.posts.some(call => call.route === '/api/sessions/observations')).toBe(false);
  });
});

describe('claude-mem gbrain import CLI', () => {
  it('parses and validates arguments', () => {
    expect(parseGbrainImportArgs([])).toEqual({ help: false, apply: false, limit: DEFAULT_APPLY_LIMIT, project: 'gbrain' });
    expect(parseGbrainImportArgs(['--apply', '--limit', '5', '--project', 'brain', '--type', 'person', '--slug-prefix', 'people/']))
      .toEqual({ help: false, apply: true, limit: 5, project: 'brain', type: 'person', slugPrefix: 'people/' });
    expect(parseGbrainImportArgs(['--all']).limit).toBe(Infinity);
    for (const bad of ['0', '-1', '1.5', 'ten', '']) {
      expect(() => parseGbrainImportArgs([`--limit=${bad}`])).toThrow('--limit must be a positive integer');
    }
    expect(() => parseGbrainImportArgs(['--limit', '5', '--all'])).toThrow('not both');
    expect(() => parseGbrainImportArgs(['--project', ' '])).toThrow();
    expect(() => parseGbrainImportArgs(['extra'])).toThrow('Unexpected argument');
    expect(parseGbrainImportArgs(['--help']).help).toBe(true);
  });

  function settings(overrides: Partial<SettingsDefaults> = {}): SettingsDefaults {
    return { ...SettingsDefaultsManager.getAllDefaults(), ...overrides };
  }

  it('previews without any worker call or state write', async () => {
    const gbrain = fakeGbrain([
      { slug: 'people/a', updated: stamp(1) },
      { slug: 'claude-mem/obs/x/1', updated: stamp(2) },
    ]);
    let connected = 0;
    const lines: string[] = [];
    const statePath = join(dir, 'state.json');
    const code = await runGbrainImport([], {
      settings: settings(), run: gbrain.run, statePath, log: silent, out: line => lines.push(line),
      connectWorker: async () => { connected += 1; throw new Error('preview must not connect'); },
    });
    expect(code).toBe(0);
    expect(connected).toBe(0);
    expect(existsSync(statePath)).toBe(false);
    expect(gbrain.calls.every(call => call.args[0] === 'list')).toBe(true);
    expect(lines.join('\n')).toContain('2 GBrain pages listed: 1 new, 0 changed, 0 unchanged, 1 skipped as Claude-Mem\'s own export');
    expect(lines.join('\n')).toContain('people/a');
    expect(lines.join('\n')).toContain('Preview only');
  });

  it('applies through the worker and records the state', async () => {
    const gbrain = fakeGbrain([{ slug: 'people/a', updated: stamp(1) }, { slug: 'people/b', updated: stamp(2) }]);
    const worker = fakeWorker();
    const statePath = join(dir, 'state.json');
    const code = await runGbrainImport(['--apply', '--limit', '1'], {
      settings: settings(), run: gbrain.run, statePath, log: silent, out: () => {}, runId: 'r',
      connectWorker: async () => ({ post: worker.post, get: worker.get }),
    });
    expect(code).toBe(0);
    expect(Object.keys(JSON.parse(readFileSync(statePath, 'utf8')).pages)).toEqual(['default:people/a']);
    // A second preview sees one unchanged and one new page.
    const lines: string[] = [];
    await runGbrainImport([], { settings: settings(), run: gbrain.run, statePath, log: silent, out: line => lines.push(line) });
    expect(lines[0]).toContain('1 new, 0 changed, 1 unchanged');
  });

  it('exits 1 and says how many pages were not imported when the worker refused some', async () => {
    const gbrain = fakeGbrain([{ slug: 'people/a', updated: stamp(1) }, { slug: 'people/b', updated: stamp(2) }]);
    const worker = fakeWorker({ observation: (_body, n) => { if (n === 1) throw new Error('claude-mem /api/sessions/observations returned 500'); return { status: 'queued' }; } });
    const error = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const code = await runGbrainImport(['--apply'], {
        settings: settings(), run: gbrain.run, statePath: join(dir, 'state.json'), log: silent, out: () => {}, runId: 'r',
        connectWorker: async () => ({ post: worker.post, get: worker.get }),
      });
      expect(code).toBe(1);
      expect(error.mock.calls.flat()).toEqual(['1 page was not imported. Run the import again to send it.']);
    } finally {
      error.mockRestore();
    }
  });

  it('refuses an excluded project before reading gbrain', async () => {
    const gbrain = fakeGbrain([{ slug: 'a', updated: stamp(1) }]);
    const code = await runGbrainImport(['--apply'], {
      settings: settings({ CLAUDE_MEM_EXCLUDED_PROJECTS: 'gbrain' }), run: gbrain.run, statePath: join(dir, 's.json'), log: silent, out: () => {},
    });
    expect(code).toBe(1);
    expect(gbrain.calls).toHaveLength(0);
  });
});
