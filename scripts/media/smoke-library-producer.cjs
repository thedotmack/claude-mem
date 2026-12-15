// This probe takes an installed plugin root. Only the fixture inputs come
// from the checkout. Every recipe executes the installed JavaScript bundle.
const assert = require('node:assert/strict');
const { readFileSync, writeFileSync, mkdtempSync, mkdirSync, existsSync, symlinkSync, rmSync, readdirSync, copyFileSync, renameSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { spawnSync } = require('node:child_process');
const { join, resolve, delimiter } = require('node:path');
const { createHash } = require('node:crypto');

// Exercise the actual Stop hook. Its saved Library registration must retain a
// reason even when the tool or native module needed for this one file is absent.
function checkMissingConverter(plugin, fixtures, missing, name) {
  const root = mkdtempSync(join(tmpdir(), 'library-missing-'));
  const runtime = join(plugin, 'library-runtime');
  const installed = join(runtime, missing === 'sharp' ? 'node_modules' : 'bin', missing);
  let moved = false;
  try {
    // Native packages resolve tools from their own runtime, even with an empty PATH.
    // The clean-room worker check may already have removed Sharp in its parent process.
    if (existsSync(installed)) {
      renameSync(installed, installed + '.smoke-disabled');
      moved = true;
    }
    const bin = join(root, 'bin');
    mkdirSync(bin);
    for (const tool of ['qpdf', 'ffprobe', 'ffmpeg']) {
      if (tool === missing) continue;
      const executable = process.env.PATH.split(delimiter).map(dir => join(dir, tool)).find(existsSync);
      if (executable) symlinkSync(executable, join(bin, tool));
    }
    const file = join(root, name);
    copyFileSync(join(fixtures,name), file);
    const transcript = join(root,'trace.jsonl');
    const lines = [
      {type:'user',message:{content:'Produce the requested file'}},
      {type:'assistant',timestamp:new Date().toISOString(),message:{content:[
        {type:'tool_use',id:'offer',name:'work_state_write',input:{fields:{work_product:file}}},
      ]}},
      {type:'user',message:{content:[{type:'tool_result',tool_use_id:'offer',content:'ok'}]}},
    ];
    writeFileSync(transcript,lines.map(line=>JSON.stringify(line)).join('\n'));
    const data = join(root,'data');
    const run = spawnSync(process.execPath, ['--no-install',join(plugin,'scripts','hook-service.cjs'),
      'hook','claude-code','summarize'], {cwd:root, encoding:'utf8', timeout:16_000,
      env:{HOME:root, PATH:bin, CLAUDE_PLUGIN_ROOT:plugin, CLAUDE_CONFIG_DIR:join(root,'config'),
        CLAUDE_MEM_DATA_DIR:data,CLAUDE_MEM_MEDIA_CAPTURE_ENABLED:'true', CLAUDE_MEM_DISABLE_SUMMARY:'1',
        CLAUDE_MEM_OBSERVER_ENABLED:'false',CLAUDE_MEM_TELEMETRY_ENABLED:'false'},
      input:JSON.stringify({session_id:'fixture',cwd:root,hook_event_name:'Stop',transcript_path:transcript})});
    assert.equal(run.status,0,run.error?.message || run.stderr);
    const records = [];
    const original = readFileSync(file);
    const originalBase64 = Buffer.from(original.toString('base64'));
    function readSaved(dir) {
      for (const entry of readdirSync(dir,{withFileTypes:true})) {
        const path = join(dir,entry.name);
        if (entry.isDirectory()) readSaved(path);
        else if (entry.isFile()) {
          const contents = readFileSync(path);
          assert.ok(!contents.includes(original) && !contents.includes(originalBase64),
            'Missing ' + missing + ' stored original bytes in ' + entry.name);
          if (entry.name.endsWith('.json')) {
            const saved = JSON.parse(contents.toString('utf8'));
            if (saved.kind === 'library_outputs') records.push(...saved.payload.files);
          }
        }
      }
    }
    readSaved(data);
    assert.ok(records.some(row => row.name === name && row.failureCode === 'decoder_unavailable'),
      'Missing ' + missing + ' did not produce a visible failure record for ' + name);
    console.log('Missing',missing,'recorded decoder_unavailable for',name);
  } finally {
    if (moved) renameSync(installed + '.smoke-disabled', installed);
    rmSync(root,{recursive:true,force:true});
  }
}

async function main() {
  const plugin = resolve(process.argv[2]);
  const producer = require(join(plugin, 'scripts', 'library-producer.cjs'));
  const fixtures = join(__dirname, '../../tests/media/fixtures/library');
  if (process.platform === 'linux') {
    if (process.argv[3] === '--missing-sharp') {
      checkMissingConverter(plugin, fixtures, 'sharp', 'page.tiff');
      return;
    }
    for (const [missing, name] of [['qpdf','report.pdf'], ['ffprobe','video.mkv'], ['ffmpeg','video.mkv'], ['soffice','sample.docx']]) {
      checkMissingConverter(plugin, fixtures, missing, name);
    }
  }
  const runtime = join(plugin, 'library-runtime');
  const packaged = existsSync(runtime);
  if (packaged) process.env.PATH = join(plugin, 'empty-path');
  const readerPath = packaged
    ? join(runtime, process.platform === 'win32' ? 'poppler/Library/bin/pdftotext.exe' : 'bin/pdftotext')
    : 'pdftotext';
  if (packaged) {
    const extracted = spawnSync(readerPath, ['-enc', 'UTF-8', '-layout', join(plugin, 'library-cmap-probe.pdf'), '-'],
      { encoding: 'utf8', timeout: 10_000 });
    assert.equal(extracted.status, 0, extracted.error?.message || extracted.stderr);
    assert.equal(extracted.stderr, '');
    assert.equal(extracted.stdout.trim(), '日本語');
    console.log('Poppler extracted Japanese text using an external character map.');
  }
  // A mono PCM wave, for FFprobe's stream selection and FFmpeg's AAC encoder.
  const samples = 8_000;
  const audio = Buffer.alloc(44 + samples * 2);
  audio.write('RIFF'); audio.writeUInt32LE(audio.length - 8, 4); audio.write('WAVEfmt ', 8);
  audio.writeUInt32LE(16, 16); audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(samples, 24); audio.writeUInt32LE(2 * samples, 28);
  audio.writeUInt16LE(2, 32); audio.writeUInt16LE(16, 34); audio.write('data', 36);
  audio.writeUInt32LE(samples * 2, 40);
  for (const [name, recipe] of Object.entries({
    'report.pdf': 'library-qpdf-v1', 'page.tiff': 'library-image-sequence-v1', 'sample.xlsx': 'library-workbook-v1',
    'audio.wav': 'library-audio-v1', 'video.mkv': 'library-video-v1', 'sample.docx': 'library-office-pdf-v1', 'sample.pptx': 'library-office-pdf-v1',
  })) {
    const bytes = name === 'audio.wav' ? audio : readFileSync(join(fixtures, name));
    const result = await producer.convertLibraryOutput(bytes, name).catch(error => {
      throw new Error(name + ' failed its installed ' + recipe + ' conversion (' + (error.code ?? error.name) + ')');
    });
    assert.equal(result.recipe, recipe);
    assert.equal(result.sourceSha256, createHash('sha256').update(bytes).digest('hex'));
    assert.equal(result.sha256, createHash('sha256').update(result.bytes).digest('hex'));
    assert.notEqual(result.sha256, result.sourceSha256);
    if (recipe === 'library-office-pdf-v1' && (packaged || process.platform === 'linux')) {
      const pages = name === 'sample.docx' ? ['Request baseline', 'Second page'] : ['Initial scope', 'Acceptance evidence'];
      const reader = spawnSync(readerPath, ['-layout', '-', '-'], {
        input: result.bytes, encoding: 'utf8', timeout: 10_000,
      });
      assert.equal(reader.status, 0, reader.error?.message || reader.stderr);
      assert.deepEqual(reader.stdout.trimEnd().split('\f').map(page => page.trim()), pages, name);
      console.log('Poppler opened', name, 'PDF pages:', pages.join(' / '));
    }
    console.log(name, result.recipe, result.bytes.length, 'bytes');
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
