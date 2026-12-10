import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readExportFiles } from '../../../src/services/history-import/export-files.js';
import { zipOf } from '../../helpers/fake-conda-package.js';

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'cmem-export-reader-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function read(path: string) {
  const files = [];
  for await (const file of readExportFiles(path)) files.push(file);
  return files;
}

describe('historical export file selection', () => {
  it('streams selected, deflated JSON entries in catalog-first order without opening attachments', async () => {
    const archive = join(root, 'export.zip');
    const bytes = zipOf({
      'data/conversations-001.json': Buffer.from('[1]'),
      'data/conversations-000.json': Buffer.from('[0]'),
      'data/projects/p1.json': Buffer.from('{"uuid":"p1"}'),
      'data/unrelated.jsonl': Buffer.from('not JSON'),
      'data/files/conversations.json': Buffer.from('not JSON'),
      'data/chat.html': Buffer.from('not JSON'),
    }, ['data/conversations-001.json']);
    await writeFile(archive, bytes);
    expect(await read(archive)).toEqual([
      {name: 'projects/p1.json', value: {uuid: 'p1'}},
      {name: 'conversations-000.json', value: [0]},
      {name: 'conversations-001.json', value: [1]},
    ]);
  });

  it.each([true, false])('ignores macOS root metadata when detecting a wrapper (metadata first: %s)', async first => {
    const archive = join(root, 'export.zip');
    const metadata = { '.DS_Store': Buffer.from('metadata') };
    const contents = { 'export/conversations.json': Buffer.from('[]') };
    await writeFile(archive, zipOf(first ? { ...metadata, ...contents } : { ...contents, ...metadata }));
    expect(await read(archive)).toEqual([{ name: 'conversations.json', value: [] }]);
  });

  it('ignores any stray root file when detecting a wrapper', async () => {
    const archive = join(root, 'export.zip');
    await writeFile(archive, zipOf({
      'Thumbs.db': Buffer.from('thumbnails'),
      'README.txt': Buffer.from('readme'),
      'export/conversations.json': Buffer.from('[]'),
    }));
    expect(await read(archive)).toEqual([{ name: 'conversations.json', value: [] }]);
  });

  it('does not treat one of two top-level folders as the wrapper', async () => {
    const archive = join(root, 'export.zip');
    await writeFile(archive, zipOf({
      'export/conversations.json': Buffer.from('[]'),
      'other/notes.txt': Buffer.from('notes'),
    }));
    await expect(read(archive)).rejects.toThrow('No conversations JSON');
  });

  it.each(['', 'work/'])('reads native JSONL from the archive root or one wrapper (%s)', async prefix => {
    const archive = join(root, 'native.zip');
    await writeFile(archive, zipOf({
      [prefix + 'session.jsonl']: Buffer.from('{"type":"session_meta"}\n{}\n'),
      [prefix + 'subagents/session.jsonl']: Buffer.from('invalid'),
      [prefix + 'attachments/input.jsonl']: Buffer.from('invalid'),
    }, [prefix + 'session.jsonl']));
    expect(await read(archive)).toEqual([{name: 'session.jsonl', value: [{type: 'session_meta'}, {}]}]);
  });

  it('never selects a directory containing only subagent logs as an export root', async () => {
    const archive = join(root, 'subagents.zip');
    await writeFile(archive, zipOf({'subagents/private.jsonl': Buffer.from('{}')}));
    await expect(read(archive)).rejects.toThrow('No conversations JSON or root-level JSONL');
  });

  it('reads only the chosen conversations shard and neighboring project metadata', async () => {
    await writeFile(join(root, 'conversations-001.json'), '[]');
    await writeFile(join(root, 'conversations-000.json'), '[]');
    await writeFile(join(root, 'projects.json'), '[]');
    await writeFile(join(root, 'users.json'), 'not JSON');
    expect((await read(join(root, 'conversations-001.json'))).map(f => f.name))
      .toEqual(['projects.json', 'conversations-001.json']);
    expect((await read(root)).map(f => f.name)).toEqual(['projects.json','conversations-000.json','conversations-001.json']);
  });

  it('reads selected native JSONL and skips unrelated nested folders', async () => {
    await writeFile(join(root, 'sample.jsonl'), '\uFEFF{}\r\n\n{"n":1}\n');
    await mkdir(join(root, 'subagents'));
    await writeFile(join(root, 'subagents', 'private.jsonl'), 'invalid');
    expect(await read(root)).toEqual([{name: 'sample.jsonl', value: [{},{n: 1}]}]);
    expect(await read(join(root, 'sample.jsonl'))).toEqual(await read(root));
  });

  it('keeps the complete lines of a JSONL transcript whose last line was cut off, and counts the cut line', async () => {
    await writeFile(join(root, 'live.jsonl'), '{"n":1}\n{"n":2}\n{"n":3,"te');
    expect(await read(join(root, 'live.jsonl'))).toEqual([{name: 'live.jsonl', value: [{n: 1}, {n: 2}], skippedLines: 1}]);
  });

  it.each([1, 2, 3])('keeps UTF-8 crossing a read window after %s bytes, from files and deflated entries', async offset => {
    const prefix = '\uFEFF{"text":"';
    const text = 'x'.repeat(64 * 1024 - Buffer.byteLength(prefix) - offset) + '😀末尾';
    const bytes = Buffer.from(prefix + text + '"}\r\n{"n":1,\r"kept":true}\r\n\n{"torn":');
    const expected = [{name: 'session.jsonl', value: [{text}, {n: 1, kept: true}], skippedLines: 1}];
    const file = join(root, 'session.jsonl');
    await writeFile(file, bytes);
    expect(await read(file)).toEqual(expected);
    const archive = join(root, 'native.zip');
    await writeFile(archive, zipOf({'session.jsonl': bytes}, ['session.jsonl']));
    expect(await read(archive)).toEqual(expected);
  });

  it('assembles a multi-window JSONL record and an unterminated final record without dropping content', async () => {
    const rows = [{text: 'begin ' + 'large record '.repeat(180000) + ' 終わり'}, null, {n: 2}];
    const file = join(root, 'long.jsonl');
    await writeFile(file, rows.map(row => JSON.stringify(row)).join('\r\n'));
    expect(await read(file)).toEqual([{name: 'long.jsonl', value: rows}]);
  });

  it.each(['', '\uFEFF', '\uFEFF\r\n\n \r\n'])('retains empty JSONL behavior for %j', async body => {
    const file = join(root, 'empty.jsonl');
    await writeFile(file, body);
    expect(await read(file)).toEqual([{name: 'empty.jsonl', value: []}]);
  });

  it('only removes a BOM at the beginning of the input and counts malformed interior lines', async () => {
    const file = join(root, 'interior.jsonl');
    await writeFile(file, '\n\uFEFF{"n":1}\r\nprivate invalid line\n{"n":2}');
    expect(await read(file)).toEqual([{name: 'interior.jsonl', value: [{n: 2}], skippedLines: 2}]);
  });

  it('still refuses a JSONL file with no parseable line', async () => {
    await writeFile(join(root, 'notes.jsonl'), 'DO_NOT_ECHO_PRIVATE_TEXT\n');
    await expect(read(join(root, 'notes.jsonl'))).rejects.toThrow(/^Invalid JSON in notes\.jsonl\.$/);
  });

  it('reports malformed input without including private JSON fragments in errors', async () => {
    const file = join(root, 'sample.json');
    await writeFile(file, 'DO_NOT_ECHO_PRIVATE_TEXT');
    await expect(read(file)).rejects.toThrow(/^Invalid JSON in sample\.json\.$/);
  });

  it('rejects an oversized compressed entry before decompression', async () => {
    const archive = join(root, 'large.zip');
    const bytes = zipOf({'conversations.json': Buffer.from('[]')}, ['conversations.json']);
    const index = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    bytes.writeUInt32LE(0x40000000, index + 24);
    await writeFile(archive, bytes);
    await expect(read(archive)).rejects.toThrow('too large');
  });
});
