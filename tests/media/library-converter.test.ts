import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { fromBufferPromise } from 'yauzl';
import { convertLibraryOutput, LibraryConversionError } from '../../src/services/media/library-converter.js';
import { libraryResourceNames } from '../../src/services/media/library-page.js';
import { writeLibraryZip } from '../../src/services/media/library-archive.js';
import { validateLibraryRepresentation } from '../../src/shared/library-representation.js';
import { libraryNativeTool } from '../../src/services/media/library-native-tools.js';
import { officePdfArguments } from '../../src/services/media/library-native-conversion.js';

const fixtures = fileURLToPath(new URL('./fixtures/library/', import.meta.url));
const source = (name: string) => readFileSync(join(fixtures, name));
const rejected = (code: string) => (e: unknown) => e instanceof LibraryConversionError && e.code === code;
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
function scratch(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'library-fidelity-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
async function unpack(bytes: Buffer) {
  const z = await fromBufferPromise(bytes, { strictFileNames: true });
  const files = new Map<string, Buffer>();
  try {
    for await (const entry of z.eachEntry()) {
      const pieces: Buffer[] = [];
      for await (const chunk of await z.openReadStreamPromise(entry)) pieces.push(chunk);
      files.set(entry.fileName, Buffer.concat(pieces));
    }
  } finally { z.close(); }
  return files;
}

test('TIFF page sequence and animated PNG preserve every full frame, order and APNG timing', async () => {
  for (const [name, width, height] of [['page.tiff', 60, 30], ['motion.png', 30, 20]] as const) {
    const input = source(name);
    const result = await convertLibraryOutput(input, name);
    assert.equal(result.sourceSha256, sha(input));
    assert.equal(result.sha256, sha(result.bytes));
    assert.notEqual(result.sha256, result.sourceSha256);
    assert.equal(result.recipe, 'library-image-sequence-v1');
    const files = await unpack(result.bytes);
    const sequence = JSON.parse(files.get('sequence.json')!.toString());
    assert.deepEqual(sequence.pages, ['page-001.webp', 'page-002.webp']);
    if (name === 'motion.png') {
      assert.deepEqual(sequence.delaysMs, [100, 230]);
      assert.equal(sequence.loop, 3);
    }
    for (const [i, page] of sequence.pages.entries()) {
      const { data, info } = await sharp(files.get(page)).raw().toBuffer({ resolveWithObject: true });
      assert.deepEqual([info.width, info.height], [width, height]);
      for (const offset of [0, data.length - info.channels]) {
        assert.ok(data[offset + (i === 0 ? 0 : 2)] > 240);
        assert.ok(data[offset + (i === 0 ? 2 : 0)] < 20);
      }
    }
  }
});

test('PDF optimization preserves independent reader text, page boxes, links and rendered pixels', async (t) => {
  const dir = scratch(t);
  const before = join(fixtures, 'report.pdf');
  const after = join(dir, 'view.pdf');
  const result = await convertLibraryOutput(readFileSync(before), 'report.pdf');
  assert.equal(result.recipe, 'library-qpdf-v1');
  writeFileSync(after, result.bytes);
  const text = (file: string) => execFileSync('pdftotext', ['-layout', file, '-']).toString();
  const inputText = text(before);
  assert.match(inputText, /Searchable request[\s\S]*Acceptance evidence/);
  assert.equal(text(after), inputText);
  const info = execFileSync('pdfinfo', [after]).toString();
  assert.match(info, /Pages:\s+2\b/);
  assert.match(info, /Page size:\s+470 x 250 pts/);
  const urls = (file: string) => execFileSync('pdfinfo', ['-url', file]).toString();
  assert.match(urls(before), /example\.com\/reference/);
  assert.equal(urls(after), urls(before));
  const render = (file: string) => execFileSync('pdftoppm', ['-f', '1', '-l', '2', '-r', '48', file]);
  assert.ok(render(before).length > 1000);
  assert.deepEqual(render(before), render(after));
});

test('native workbook retains worksheet order, formulas, styles, chart and relationships without transcoding', async () => {
  const book = source('sample.xlsx');
  const result = await convertLibraryOutput(book, 'sample.xlsx');
  assert.equal(result.recipe, 'library-workbook-v1');
  const packaged = (await unpack(result.bytes)).get('sample.xlsx')!;
  assert.deepEqual(packaged, book);
  const sheets = await unpack(packaged);
  assert.match(sheets.get('xl/workbook.xml')!.toString(), /name="Costs"[\s\S]*name="Summary"/);
  assert.match(sheets.get('xl/worksheets/sheet1.xml')!.toString(), /<v>6<\/v>[\s\S]*<f>A2\*2<\/f>/);
  assert.ok(sheets.get('xl/styles.xml')!.length);
  assert.ok(sheets.get('xl/charts/chart1.xml')!.toString().includes('barChart'));
  assert.ok(sheets.has('xl/drawings/_rels/drawing1.xml.rels'));
  const encoding = Buffer.concat([Buffer.from([255, 254]), Buffer.from('Room,Units\r\nA,6\r\n', 'utf16le')]);
  const csv = await convertLibraryOutput(encoding, 'hourly.csv');
  assert.deepEqual((await unpack(csv.bytes)).get('hourly.csv'), encoding);
});

test('offline publications include only referenced authorized snapshots, including stylesheet dependencies', async () => {
  const html = Buffer.from('<!doctype html><link rel="stylesheet" href="styles/visual.css"><img src="cover.png"><script>window.unsafe=true</script>');
  const css = Buffer.from('.panel{background:url(../tile.png)}');
  const resources = new Map(Object.entries({ 'styles/visual.css': css, 'cover.png': Buffer.from('cover'), 'tile.png': Buffer.from('tile'),
    'unmentioned.txt': Buffer.from('private') }));
  const r = await convertLibraryOutput(html, 'index.html', { resources });
  assert.equal(r.mimeType, 'application/zip');
  assert.deepEqual(await unpack(r.bytes), new Map([['index.html', html], ['styles/visual.css', css], ['cover.png', resources.get('cover.png')!], ['tile.png', resources.get('tile.png')!]]));
  assert.deepEqual(libraryResourceNames(Buffer.from('![test][cover]\n\n[cover]: cover.png'), 'index.md'), ['cover.png']);
  await assert.rejects(convertLibraryOutput(html, 'index.html'), rejected('unsupported_source'));
  for (const ref of ['../outside.png', '/outside.png', 'file:///secret', 'https://example.com/remote.png']) {
    await assert.rejects(convertLibraryOutput(Buffer.from('<img src="' + ref + '">'), 'index.html', { resources }), rejected('unsupported_source'));
  }
});

test('FFmpeg produces decodable H.264 video, AAC stereo and searchable captions over the original duration', async (t) => {
  const dir = scratch(t);
  const ffmpeg = libraryNativeTool('ffmpeg'), ffprobe = libraryNativeTool('ffprobe');
  const video = join(dir, 'source.mkv'), audio = join(dir, 'source.wav');
  const captions = join(dir, 'captions.srt');
  writeFileSync(captions, '1\n00:00:00,200 --> 00:00:01,800\nRequested result\n');
  execFileSync(ffmpeg, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=128x96:rate=16:duration=2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-i', captions, '-map', '0', '-map', '1', '-map', '2', '-threads:v', '1',
    '-c:v', 'libx264', '-c:a', 'aac', '-c:s', 'srt', video]);
  execFileSync(ffmpeg, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-ac', '2', audio]);
  for (const [path, isVideo] of [[video, true], [audio, false]] as const) {
    const result = await convertLibraryOutput(readFileSync(path), path);
    assert.equal(result.recipe, isVideo ? 'library-video-v1' : 'library-audio-v1');
    const output = join(dir, 'converted.' + result.extension);
    writeFileSync(output, result.bytes);
    const info = JSON.parse(execFileSync(ffprobe, ['-v', 'error', '-show_entries',
      'format=duration:stream=codec_name,width,height,channels', '-of', 'json', output]).toString());
    assert.ok(Math.abs(Number(info.format.duration) - (isVideo ? 2 : 1)) < 0.3);
    if (isVideo) {
      assert.deepEqual(info.streams.map((s: {codec_name: string}) => s.codec_name), ['h264', 'aac', 'mov_text']);
      assert.deepEqual([info.streams[0].width, info.streams[0].height], [128, 96]);
      const subtitles = execFileSync(ffmpeg, ['-v', 'error', '-i', output, '-map', '0:s:0', '-f', 'srt', 'pipe:1']);
      assert.match(subtitles.toString(), /Requested result/);
      for (const point of [0.2, 1.0, 1.8]) {
        const frame = execFileSync(ffmpeg, ['-v', 'error', '-ss', String(point), '-i', output, '-frames:v', '1',
          '-threads:v', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1']);
        assert.equal((await sharp(frame).metadata()).width, 128);
      }
    } else {
      assert.equal(info.streams[0].channels, 2);
      assert.equal(info.streams[0].codec_name, 'aac');
      const pcm = execFileSync(ffmpeg, ['-v', 'error', '-i', output, '-f', 's16le', 'pipe:1']);
      assert.ok(pcm.some(byte => byte > 128));
    }
  }
});

test('headless Office renders independently authored text and slide ordering; spreadsheet recalculates in a native reader', async (t) => {
  const dir = scratch(t);
  for (const [name, expected, size] of [['sample.docx', ['Request baseline', 'Second page'], /612 x 792 pts/],
    ['sample.pptx', ['Initial scope', 'Acceptance evidence'], /720 x 540 pts/]] as const) {
    const result = await convertLibraryOutput(source(name), name);
    assert.equal(result.recipe, 'library-office-pdf-v1');
    const file = join(dir, name + '.pdf');
    writeFileSync(file, result.bytes);
    const info = execFileSync('pdfinfo', [file]).toString();
    assert.match(info, /Pages:\s+2\b/);
    assert.match(info, size);
    const pages = execFileSync('pdftotext', ['-layout', file, '-']).toString().trimEnd().split('\f');
    assert.deepEqual(pages.map(page => page.trim()), expected);
  }
  const result = await convertLibraryOutput(source('sample.xlsx'), 'sample.xlsx');
  const file = join(dir, 'check.xlsx');
  writeFileSync(file, (await unpack(result.bytes)).get('sample.xlsx')!);
  execFileSync(libraryNativeTool('soffice'), officePdfArguments(join(dir, 'profile'), file), {
    env: { ...process.env, XDG_CACHE_HOME: dir }, timeout: 30_000,
  });
  const sheet = execFileSync('pdftotext', ['-layout', join(dir, 'check.pdf'), '-']).toString();
  assert.match(sheet, /Hours\s+Double\s+6\s+12\b/);
});

test('embedded content remains functional; corrupt, unknown, unavailable and timed-out inputs expose safe reasons', async () => {
  const parts = await unpack(source('sample.docx'));
  parts.set('word/embeddings/content.bin', Buffer.from('embedded chart'));
  const doc = await writeLibraryZip(parts, 1024 * 1024);
  const returned = await convertLibraryOutput(doc, 'interactive.docx');
  assert.equal(returned.recipe, 'library-functional-v1');
  assert.deepEqual((await unpack(returned.bytes)).get('interactive.docx'), doc);
  await assert.rejects(convertLibraryOutput(Buffer.from([0xff, 0, 1]), 'unknown.bin'), rejected('unsupported_format'));
  await assert.rejects(convertLibraryOutput(Buffer.from('%PDF-1.7\nwrong'), 'wrong.pdf'), rejected('unsupported_format'));
  await assert.rejects(convertLibraryOutput(Buffer.alloc(0), 'empty.pdf'), rejected('unsupported_source'));
  await assert.rejects(convertLibraryOutput(doc, 'wrong.xlsx'), rejected('mime_mismatch'));
  await assert.rejects(convertLibraryOutput(source('report.pdf'), 'report.pdf', { deadlineMs: Date.now() - 1 }), rejected('conversion_timeout'));
  const oldPath = process.env.PATH;
  try {
    process.env.PATH = join(fixtures, 'no-executable-tools');
    if (libraryNativeTool('qpdf') === 'qpdf') await assert.rejects(convertLibraryOutput(source('report.pdf'), 'missing-tool.pdf'), rejected('decoder_unavailable'));
  } finally { process.env.PATH = oldPath; }
  assert.equal(validateLibraryRepresentation(returned.bytes, { ...returned, mimeType: 'text/html' }), false);
});

test('documents with a macro part or an external relationship stay in their native package', async () => {
  for (const marker of ['macro', 'external relationship']) {
    const parts = await unpack(source('sample.docx'));
    if (marker === 'macro') {
      parts.set('word/vbaProject.bin', Buffer.from('inert fixture'));
    } else {
      const path = 'word/_rels/document.xml.rels';
      const link = '<Relationship Id="rIdFixture" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" ' +
        'Target="https://example.invalid/" TargetMode="External"/>';
      parts.set(path, Buffer.from(parts.get(path)!.toString().replace('</Relationships>', link + '</Relationships>')));
    }
    const doc = await writeLibraryZip(parts, 1024 * 1024);
    const result = await convertLibraryOutput(doc, 'reference.docx');
    assert.equal(result.recipe, 'library-functional-v1', marker);
    assert.deepEqual((await unpack(result.bytes)).get('reference.docx'), doc);
  }
});
