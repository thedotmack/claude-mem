import { describe, it, expect, beforeEach, afterEach, spyOn } from 'bun:test';
import * as fs from 'fs';
import { chmodSync, mkdtempSync, mkdirSync, symlinkSync, writeFileSync, rmSync, utimesSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  parseMemoryFrontmatter,
  deriveTitle,
  scanMemorySource,
  dryRunMemorySource,
  buildMemoryObservation,
  ingestMemorySource,
  memoryDirForCwd,
  MemorySourceError,
  MAX_MEMORY_FILE_BYTES,
  formatMemoryDryRunReport,
  type MemoryDirRef,
  type MemoryDryRunReport,
  type MemoryFileRef,
  type MemoryObservationToStore,
} from '../../src/services/memory/ingest.js';
import { _resetRedactionConfigCache } from '../../src/utils/redaction.js';

const FM = [
  '---',
  'name: recent-work',
  'description: "What was done last session"',
  'metadata:',
  '  node_type: memory',
  '  type: project',
  '  originSessionId: abc-123',
  '---',
  '',
  '## Recent Work',
  '',
  '- did a thing with alertmanager',
].join('\n');

describe('parseMemoryFrontmatter', () => {
  it('extracts name/description and nested metadata.type/originSessionId, strips body', () => {
    const { frontmatter, body } = parseMemoryFrontmatter(FM);
    expect(frontmatter.name).toBe('recent-work');
    expect(frontmatter.description).toBe('What was done last session');
    expect(frontmatter.type).toBe('project');
    expect(frontmatter.originSessionId).toBe('abc-123');
    expect(frontmatter.nodeType).toBe('memory');
    expect(body.startsWith('## Recent Work')).toBe(true);
    expect(body).not.toContain('originSessionId');
  });

  it('returns empty frontmatter and original body when there is no block', () => {
    const raw = '# Just markdown\n\nno frontmatter here';
    const { frontmatter, body } = parseMemoryFrontmatter(raw);
    expect(frontmatter).toEqual({});
    expect(body).toBe(raw);
  });

  it('does not treat an unterminated --- as frontmatter', () => {
    const raw = '---\nname: x\n(no close)';
    const { frontmatter, body } = parseMemoryFrontmatter(raw);
    expect(frontmatter).toEqual({});
    expect(body).toBe(raw);
  });

  it('does not treat a ---- horizontal rule as a frontmatter opener', () => {
    const raw = ['----', '# Deployment notes', '', 'Keep the rollback command.', '', '---', 'Next section'].join('\n');
    const { frontmatter, body } = parseMemoryFrontmatter(raw);
    expect(frontmatter).toEqual({});
    expect(body).toBe(raw);
    expect(deriveTitle('deployment.md', frontmatter, body)).toBe('Deployment notes');
  });

  it('does not treat an indented --- line as a frontmatter opener (body preserved)', () => {
    const raw = ['    ---', '# Deployment notes', '', 'Keep the rollback command.', '', '---', 'Next section'].join('\n');
    const { frontmatter, body } = parseMemoryFrontmatter(raw);
    expect(frontmatter).toEqual({});
    expect(body).toBe(raw);
    expect(deriveTitle('deployment.md', frontmatter, body)).toBe('Deployment notes');
  });

  it('still parses frontmatter when the file uses CRLF line endings', () => {
    const raw = ['---', 'name: crlf-work', '---', '', '## Body'].join('\r\n');
    const { frontmatter, body } = parseMemoryFrontmatter(raw);
    expect(frontmatter.name).toBe('crlf-work');
    expect(body).toContain('## Body');
  });
});

describe('deriveTitle', () => {
  it('prefers frontmatter name', () => {
    expect(deriveTitle('f.md', { name: 'the-name' }, '# H1\n')).toBe('the-name');
  });
  it('falls back to first H1 then H2 then filename', () => {
    expect(deriveTitle('f.md', {}, '## only h2\n')).toBe('only h2');
    expect(deriveTitle('topic.md', {}, 'plain text, no heading')).toBe('topic');
    expect(deriveTitle('f.md', {}, '# the h1\n## later h2')).toBe('the h1');
  });
});

describe('memoryDirForCwd', () => {
  // The returned path is joined with the platform separator, so the expected
  // tail is built the same way instead of hard-coding a forward slash.
  it('encodes the cwd path with dashes', () => {
    expect(memoryDirForCwd('/home/u/code/mm/obs')).toContain(join('-home-u-code-mm-obs', 'memory'));
  });

  it('dashes dots too, as Claude Code names its project dirs', () => {
    expect(memoryDirForCwd('/Users/john.doe/proj')).toContain(join('-Users-john-doe-proj', 'memory'));
  });
});

describe('scanMemorySource', () => {
  let root: string;
  let memDir: string;

  beforeEach(() => {
    // Layout: <root>/<encoded>/{*.jsonl, memory/{MEMORY.md, recent-work.md, empty.md}}
    root = mkdtempSync(join(tmpdir(), 'memscan-'));
    const projectDir = join(root, '-home-u-code-mm-obs');
    memDir = join(projectDir, 'memory');
    mkdirSync(memDir, { recursive: true });
    // Sibling transcript carrying cwd, so project resolves.
    writeFileSync(
      join(projectDir, 's.jsonl'),
      JSON.stringify({ type: 'user', cwd: '/home/u/code/mm/obs', message: { content: 'hi' } }) + '\n'
    );
    writeFileSync(join(memDir, 'MEMORY.md'), '# Index\n- [recent](recent-work.md)\n');
    writeFileSync(join(memDir, 'recent-work.md'), FM);
    writeFileSync(join(memDir, 'empty.md'), '---\nname: empty\n---\n');
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('enumerates topic files, skips the MEMORY.md index, resolves cwd', async () => {
    const [ref] = await scanMemorySource(memDir, { root });
    expect(ref.indexFile?.fileName).toBe('MEMORY.md');
    const names = ref.files.map(f => f.fileName);
    expect(names).toContain('recent-work.md');
    expect(names).not.toContain('MEMORY.md');
    expect(ref.cwd).toBe('/home/u/code/mm/obs');
    expect(ref.project).toBe('obs');
  });

  it('accepts the parent project dir and finds its memory/ subdir', async () => {
    const [ref] = await scanMemorySource(join(root, '-home-u-code-mm-obs'), { root });
    expect(ref.files.some(f => f.fileName === 'recent-work.md')).toBe(true);
  });

  it('dry-run counts both files but only the nonempty body becomes an observation', async () => {
    const report = await dryRunMemorySource(memDir, { root });
    expect(report.totals.files).toBe(2);
    expect(formatMemoryDryRunReport(report)).toContain('2 files → 1 obs');
    expect(report.totals.observations).toBe(1);
    expect(report.totals.bytes).toBe(Buffer.byteLength('## Recent Work\n\n- did a thing with alertmanager'));
    expect(report.dirs[0].indexSkipped).toBe(true);
    expect(report.totals.cwdUnresolved).toBe(0);
  });

  it('throws on a missing source', async () => {
    await expect(scanMemorySource(join(root, 'nope'), { root })).rejects.toThrow(MemorySourceError);
  });

  it('refuses a source outside the projects directory', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'memscan-outside-'));
    try {
      writeFileSync(join(outside, 'secret.md'), '# not a memory\n');
      await expect(scanMemorySource(outside, { root })).rejects.toThrow(MemorySourceError);
      await expect(scanMemorySource(join(root, '..'), { root })).rejects.toThrow(MemorySourceError);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('never follows a symlinked note file, and stores nothing from it (R5-4)', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'memscan-secret-'));
    try {
      const secrets = join(outside, 'credentials');
      writeFileSync(secrets, '[default]\naws_secret_access_key = SHOULD-NEVER-BE-STORED\n');
      symlinkSync(secrets, join(memDir, 'notes.md'), 'file');

      const [ref] = await scanMemorySource(memDir, { root });
      expect(ref.files.map(f => f.fileName)).not.toContain('notes.md');
      expect(ref.skipped.map(entry => entry.fileName)).toEqual(['notes.md']);

      const stored: MemoryObservationToStore[] = [];
      const report = await ingestMemorySource(memDir, { root }, {
        storeMemoryObservation: async obs => {
          stored.push(obs);
          return { id: stored.length, deduped: false };
        },
      });
      expect(JSON.stringify(stored)).not.toContain('SHOULD-NEVER-BE-STORED');
      expect(report.files.find(f => f.file === 'notes.md')?.status).toBe('skipped');
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  // Windows has no O_NOFOLLOW; there the lstat check alone is the guard.
  it.skipIf(process.platform === 'win32')('never follows a note swapped for a symlink after its check', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'memscan-swap-'));
    // The scan reads the realpath of the source (macOS tmpdir is a symlink).
    const swapped = join(fs.realpathSync(memDir), 'notes.md');
    // lstat still sees the plain note that was there a moment before the swap.
    const realLstatSync = fs.lstatSync;
    const lstatSpy = spyOn(fs, 'lstatSync').mockImplementation(((path: fs.PathLike) =>
      realLstatSync(path === swapped ? join(memDir, 'recent-work.md') : path)) as typeof fs.lstatSync);
    try {
      const secrets = join(outside, 'credentials');
      writeFileSync(secrets, '[default]\naws_secret_access_key = SHOULD-NEVER-BE-STORED\n');
      symlinkSync(secrets, swapped, 'file');

      const [ref] = await scanMemorySource(memDir, { root });
      expect(JSON.stringify(ref)).not.toContain('SHOULD-NEVER-BE-STORED');
      expect(ref.unreadable.map(entry => entry.fileName)).toEqual(['notes.md']);
    } finally {
      lstatSpy.mockRestore();
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('skips a note larger than the size cap', async () => {
    writeFileSync(join(memDir, 'huge.md'), `# huge\n\n${'x'.repeat(MAX_MEMORY_FILE_BYTES + 1)}`);

    const [ref] = await scanMemorySource(memDir, { root });
    expect(ref.files.map(f => f.fileName)).not.toContain('huge.md');
    expect(ref.skipped.map(entry => entry.fileName)).toEqual(['huge.md']);
  });

  it('does not follow a symlinked memory dir out of the projects directory', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'memscan-link-'));
    try {
      writeFileSync(join(outside, 'secret.md'), '# outside\n\nprivate notes');
      const linkedProject = join(root, '-home-u-code-linked');
      mkdirSync(linkedProject);
      symlinkSync(outside, join(linkedProject, 'memory'), 'dir');

      await expect(scanMemorySource(linkedProject, { root })).rejects.toThrow(MemorySourceError);
      const swept = await scanMemorySource(root, { all: true, root });
      expect(swept.map(ref => ref.encodedName)).toEqual(['-home-u-code-mm-obs']);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'reports an unreadable file and still reads the rest',
    async () => {
      const locked = join(memDir, 'locked.md');
      writeFileSync(locked, '# locked\n\nunreadable');
      chmodSync(locked, 0o000);
      try {
        const [ref] = await scanMemorySource(memDir, { root });
        expect(ref.unreadable.map(entry => entry.fileName)).toEqual(['locked.md']);
        expect(ref.files.map(f => f.fileName)).toContain('recent-work.md');
        expect((await dryRunMemorySource(memDir, { root })).totals.unreadable).toBe(1);
      } finally {
        chmodSync(locked, 0o644);
      }
    },
  );
});

describe('buildMemoryObservation', () => {
  const ref = { project: 'obs', cwd: '/home/u/code/mm/obs', encodedName: '-enc' } as MemoryDirRef;
  const file = {
    fileName: 'recent-work.md',
    title: 'recent-work',
    body: '## Recent Work\n- thing',
    mtimeEpoch: 1_700_000_000_000,
    frontmatter: { type: 'project', originSessionId: 'abc-123', description: 'desc' },
  } as MemoryFileRef;

  it('maps body→narrative, backdates to mtime, carries provenance', () => {
    const obs = buildMemoryObservation(ref, file);
    expect(obs.project).toBe('obs');
    expect(obs.type).toBe('discovery');
    expect(obs.title).toBe('recent-work');
    expect(obs.narrative).toBe('## Recent Work\n- thing');
    expect(obs.createdAtEpoch).toBe(1_700_000_000_000);
    expect(obs.concepts).toContain('memory-import');
    expect(obs.concepts).toContain('memory-type:project');
    expect(obs.metadata.originSessionId).toBe('abc-123');
    expect(obs.metadata.source).toBe('memory-import');
    expect(obs.subtitle).toBe('desc');
  });
});

describe('ingestMemorySource (fake deps)', () => {
  let root: string;
  let memDir: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'memingest-'));
    const projectDir = join(root, '-home-u-code-mm-obs');
    memDir = join(projectDir, 'memory');
    mkdirSync(memDir, { recursive: true });
    writeFileSync(
      join(projectDir, 's.jsonl'),
      JSON.stringify({ type: 'user', cwd: '/home/u/code/mm/obs', message: { content: 'hi' } }) + '\n'
    );
    writeFileSync(join(memDir, 'MEMORY.md'), '# Index\n');
    writeFileSync(join(memDir, 'a.md'), FM);
    writeFileSync(join(memDir, 'empty.md'), '---\nname: empty\n---\n');
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('stores non-index, non-empty files and skips empty bodies', async () => {
    const stored: MemoryObservationToStore[] = [];
    const report = await ingestMemorySource(memDir, { root }, {
      storeMemoryObservation: async obs => {
        stored.push(obs);
        return { id: stored.length, deduped: false };
      },
    });
    expect(report.found).toBe(2); // a.md + empty.md (MEMORY.md excluded at scan)
    expect(report.stored).toBe(1); // a.md only
    expect(report.skipped).toBe(1); // empty.md skipped (empty body)
    expect(stored.map(o => o.title)).toEqual(['recent-work']);
  });

  it('reports deduped when the store says so (idempotency)', async () => {
    const report = await ingestMemorySource(memDir, { root }, {
      storeMemoryObservation: async () => ({ id: 1, deduped: true }),
    });
    expect(report.stored).toBe(0);
    expect(report.deduped).toBe(1);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'reports an unreadable file as failed and stores the rest (one bad file never aborts the run)',
    async () => {
      const locked = join(memDir, 'locked.md');
      writeFileSync(locked, '# locked\n\nunreadable');
      chmodSync(locked, 0o000);
      try {
        const report = await ingestMemorySource(memDir, { root }, {
          storeMemoryObservation: async () => ({ id: 1, deduped: false }),
        });
        expect(report.stored).toBe(1);
        expect(report.failed).toBe(1);
        expect(report.files.find(f => f.file === 'locked.md')?.status).toBe('failed');
      } finally {
        chmodSync(locked, 0o644);
      }
    },
  );
});

describe('CLAUDE_MEM_EXCLUDED_PROJECTS', () => {
  let root: string;

  /** One project folder with one note. Without a transcript its cwd cannot be resolved. */
  function addProject(cwd: string, { transcript = true } = {}): void {
    const projectDir = join(root, cwd.replace(/[^a-zA-Z0-9]/g, '-'));
    mkdirSync(join(projectDir, 'memory'), { recursive: true });
    writeFileSync(join(projectDir, 'memory', 'note.md'), `# Note\n\nfrom ${cwd}`);
    if (transcript) writeFileSync(join(projectDir, 's.jsonl'), JSON.stringify({ type: 'user', cwd }) + '\n');
  }

  async function ingestAll(excludedProjects?: unknown) {
    const stored: string[] = [];
    const report = await ingestMemorySource(root, { root, all: true, excludedProjects }, {
      storeMemoryObservation: async obs => {
        stored.push(obs.narrative.split('from ')[1]);
        return { id: stored.length, deduped: false };
      },
    });
    return { report, stored: stored.sort() };
  }

  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'memexcluded-')); });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('never stores the notes of an excluded project and says why', async () => {
    addProject('/srv/clients/secret');
    addProject('/srv/open/app');

    const { report, stored } = await ingestAll('/srv/clients/**');
    expect(stored).toEqual(['/srv/open/app']);
    expect(report).toMatchObject({ found: 2, stored: 1, skipped: 1 });
    expect(report.files.find(f => f.project === 'secret')).toMatchObject({ status: 'skipped', reason: 'project-excluded' });
  });

  it('reads the setting when the caller passes none, as the worker and the CLI do', async () => {
    addProject('/srv/clients/secret');
    addProject('/srv/open/app');

    const previous = process.env.CLAUDE_MEM_EXCLUDED_PROJECTS;
    process.env.CLAUDE_MEM_EXCLUDED_PROJECTS = '/srv/clients/**';
    try {
      expect((await ingestAll()).stored).toEqual(['/srv/open/app']);
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_MEM_EXCLUDED_PROJECTS;
      else process.env.CLAUDE_MEM_EXCLUDED_PROJECTS = previous;
    }
  });

  it('still excludes a project whose transcripts Claude Code has deleted', async () => {
    addProject('/srv/clients/secret_plan', { transcript: false });
    addProject('/srv/open/app', { transcript: false });

    expect((await ingestAll(['/srv/clients/**'])).stored).toEqual(['/srv/open/app']);
    expect((await ingestAll('secret_plan')).stored).toEqual(['/srv/open/app']);
  });

  it('counts an excluded project as nothing to store in the dry run', async () => {
    addProject('/srv/clients/secret', { transcript: false });
    addProject('/srv/open/app');

    const report = await dryRunMemorySource(root, { root, all: true, excludedProjects: '/srv/clients/**' });
    expect(report.totals).toMatchObject({ files: 2, observations: 1, cwdUnresolved: 0 });
    const text = formatMemoryDryRunReport(report);
    expect(text).toContain('1 files → 0 obs, 0 B, excluded by CLAUDE_MEM_EXCLUDED_PROJECTS');
    expect(text).not.toContain('WARNING');
  });
});

describe('formatMemoryDryRunReport', () => {
  const report = (bytes: number): MemoryDryRunReport => ({
    source: '/home/u/.claude/projects',
    all: true,
    requireCwd: false,
    dirs: [
      {
        encodedName: '-home-u-code-x',
        project: 'x',
        cwdResolved: true,
        excluded: false,
        files: 3,
        observations: 3,
        indexSkipped: true,
        bytes,
        unreadable: 0,
        skipped: 0,
      },
    ],
    totals: { dirs: 1, files: 3, observations: 3, bytes, cwdUnresolved: 0, unreadable: 0, skipped: 0 },
  });
  const total = (bytes: number) =>
    formatMemoryDryRunReport(report(bytes))
      .split('\n')
      .find((line) => line.startsWith('TOTAL:'))!;

  it('reads a prose total in the unit its rounded figure lands in', () => {
    // A dry run is read before a bulk import to judge how much prose would be stored, so the total
    // has to keep one readable unit: 1024 KiB is not a size anyone writes, and KB is 1_000 bytes.
    expect(total(1536)).toBe('TOTAL: 1 memory dirs → 3 files = ~3 observations (1.5 KiB prose)');
    expect(total(1024 * 1024 - 1)).toContain('(1.0 MiB prose)');
    expect(total(1024 * 1024 - 1024)).toContain('(1023.0 KiB prose)');
    expect(total(3 * 1024 * 1024 * 1024)).toContain('(3.00 GiB prose)');
    expect(total(700)).toContain('(700 B prose)');
  });
});

describe('memory ingest cleans private blocks and secrets', () => {
  const PASSWORD = 'plumjam-Nine9jars';
  const TOKEN = `ghp_${'a1B2c3D4e5F6'.repeat(3)}`;
  const prevGeneric = process.env.CLAUDE_MEM_REDACT_GENERIC_ENABLED;
  let root: string;
  let memDir: string;

  beforeEach(() => {
    process.env.CLAUDE_MEM_REDACT_GENERIC_ENABLED = 'true';
    _resetRedactionConfigCache();
    root = mkdtempSync(join(tmpdir(), 'memprivacy-'));
    const projectDir = join(root, '-home-u-code-mm-obs');
    memDir = join(projectDir, 'memory');
    mkdirSync(memDir, { recursive: true });
    writeFileSync(
      join(projectDir, 's.jsonl'),
      JSON.stringify({ type: 'user', cwd: '/home/u/code/mm/obs', message: { content: 'hi' } }) + '\n'
    );
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    if (prevGeneric === undefined) delete process.env.CLAUDE_MEM_REDACT_GENERIC_ENABLED;
    else process.env.CLAUDE_MEM_REDACT_GENERIC_ENABLED = prevGeneric;
    _resetRedactionConfigCache();
  });

  it('strips private blocks and redacts secrets from note fields and skips all-private bodies', async () => {
    writeFileSync(
      join(memDir, 'deploy.md'),
      [
        '---',
        `name: "deploy <private>backdoor</private> password: ${PASSWORD}"`,
        `description: "release notes <private>side door</private> token=${TOKEN}"`,
        'metadata:',
        '  type: project',
        '---',
        '',
        `Use CI deploy key ${TOKEN} and password: ${PASSWORD}.`,
        '<private>never store this secret</private>',
      ].join('\n'),
    );
    writeFileSync(
      join(memDir, 'all-private.md'),
      [
        '---',
        'name: "<private>hidden title</private>"',
        '---',
        '',
        '<private>entirely private body</private>',
      ].join('\n'),
    );
    writeFileSync(
      join(memDir, 'fallback-title.md'),
      [
        '---',
        'name: "<private>secret name</private>"',
        '---',
        '',
        '# <private>secret heading</private>',
        '',
        '## Safe Heading',
        '',
        'Public note body.',
      ].join('\n'),
    );

    const dryRun = await dryRunMemorySource(memDir, { root });
    expect(dryRun.totals.files).toBe(3);
    expect(dryRun.totals.observations).toBe(2);

    const stored: MemoryObservationToStore[] = [];
    const report = await ingestMemorySource(memDir, { root }, {
      storeMemoryObservation: async obs => {
        stored.push(obs);
        return { id: stored.length, deduped: false };
      },
    });
    expect(report.stored).toBe(2);
    expect(report.skipped).toBe(1);
    expect(report.files.find(f => f.file === 'all-private.md')?.reason).toBe('empty-body');

    const serialized = JSON.stringify(stored);
    for (const secret of [PASSWORD, TOKEN, 'backdoor', 'side door', 'never store this secret', 'entirely private body', 'secret name', 'secret heading']) {
      expect(serialized).not.toContain(secret);
    }
    expect(serialized).toContain('generic_password');
    expect(stored.find(o => o.sourceFile === 'fallback-title.md')?.title).toBe('Safe Heading');
  });

  it('cleans title, description, type, and body in buildMemoryObservation before cutting at limits', () => {
    const ref = { project: 'obs', cwd: '/home/u/code/mm/obs', encodedName: '-enc' } as MemoryDirRef;
    const longPrivate = `<private>${'secret '.repeat(60)}</private>`;
    const obs = buildMemoryObservation(ref, {
      fileName: 'fallback-note.md',
      title: `${'a'.repeat(180)} ${longPrivate}`,
      body: `Keep this ${TOKEN} <private>drop me</private>`,
      mtimeEpoch: 1_700_000_000_000,
      frontmatter: {
        description: `${'b'.repeat(280)} ${longPrivate}`,
        type: '<private>hidden-type</private>',
        originSessionId: '<private>hidden-session</private>',
      },
    } as MemoryFileRef);

    expect(obs.title).toBe('a'.repeat(180));
    expect(obs.subtitle).toBe('b'.repeat(280));
    expect(obs.concepts).toContain('memory-type:topic');
    expect(obs.originSessionId).toBeUndefined();
    expect(obs.metadata.originSessionId).toBeUndefined();
    const serialized = JSON.stringify(obs);
    for (const secret of [TOKEN, 'secret', 'drop me', 'hidden-type', 'hidden-session', '<private>']) {
      expect(serialized).not.toContain(secret);
    }

    const allPrivateTitle = buildMemoryObservation(ref, {
      fileName: 'fallback-note.md',
      title: '<private>only private</private>',
      body: 'Safe body',
      mtimeEpoch: 1_700_000_000_000,
      frontmatter: {},
    } as MemoryFileRef);
    expect(allPrivateTitle.title).toBe('fallback-note');
  });
});
