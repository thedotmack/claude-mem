// Exercise the universal npm CLI with the release archive already on disk.
// This is also the offline installation path used by marketplace-only clients.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const archive = resolve(process.argv[2]);
const { version } = JSON.parse(await readFile(join(repo, 'package.json'), 'utf8'));
const target = process.platform + '-' + process.arch;
const scratch = await mkdtemp(join(tmpdir(), 'cmem-library-install-'));
const source = join(scratch, 'package');
const data = join(scratch, 'data');
const installed = join(data, 'native-library', version, target);
const env = { ...process.env, HOME: scratch, CLAUDE_MEM_DATA_DIR: data, CLAUDE_MEM_LIBRARY_ARCHIVE: archive,
  CLAUDE_MEM_OBSERVER_ENABLED: 'false', CLAUDE_MEM_MEDIA_INFERENCE_ENABLED: 'false', NODE_PATH: '', DO_NOT_TRACK: '1' };
delete env.CLAUDE_PLUGIN_ROOT;

async function run(command, args, options = {}) {
  const child = spawn(command, args, { env, cwd: scratch, stdio: 'inherit', ...options });
  return new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', resolve); });
}

try {
  const npmCli = process.env.npm_execpath;
  const cmd = npmCli ? process.execPath : process.platform === 'win32' ? 'npm.cmd' : 'npm';
  assert.equal(await run(cmd, [...(npmCli ? [npmCli] : []), 'pack', '--silent', '--ignore-scripts'],
    { cwd: repo, shell: !npmCli && process.platform === 'win32', env: { ...env, npm_config_pack_destination: scratch } }), 0);
  assert.equal(await run('tar', ['-xzf', `claude-mem-${version}.tgz`]), 0);
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(archive)) { size += chunk.length; hash.update(chunk); }
  const manifest = join(source, 'plugin/library-distributions.json');
  const catalog = sha256 => JSON.stringify({ version, targets: { [target]: { size, sha256 } } });
  const cli = [join(source, 'dist/npx-cli/index.js'), 'install', '--library-converters'];
  await writeFile(manifest, catalog('0'.repeat(64)));
  assert.notEqual(await run(process.execPath, cli), 0, 'refuse a corrupt release even if tools exist on PATH');
  await assert.rejects(access(installed), 'partial files must not be visible');
  await writeFile(manifest, catalog(hash.digest('hex')));
  const bin = join(scratch, 'empty-path');
  await mkdir(bin);
  const installedEnv = { ...env, PATH: bin };
  assert.equal(await run(process.execPath, cli, { env: installedEnv }), 0);
  assert.equal(await run(process.execPath, cli, {
    env: { ...installedEnv, CLAUDE_MEM_LIBRARY_ARCHIVE: join(scratch, 'absent.tgz') },
  }), 0, 'a repeated installation must work offline without the archive');

  // A present Sharp manifest and converter executable can mask a missing
  // native module or a broken binary. The same command must restore each.
  const sharpLib = join(installed, 'node_modules', '@img', 'sharp-' + target, 'lib');
  const nativeModule = (await readdir(sharpLib)).find(name => name.endsWith('.node'));
  assert.ok(nativeModule);
  await rm(join(sharpLib, nativeModule));
  assert.equal(await run(process.execPath, cli, { env: installedEnv }), 0, 'restore the missing Sharp native module');
  await access(join(sharpLib, nativeModule));
  const qpdf = join(installed, 'bin', process.platform === 'win32' ? 'qpdf.exe' : 'qpdf');
  await writeFile(qpdf, 'corrupt binary');
  assert.equal(await run(process.execPath, cli, { env: installedEnv }), 0, 'restore a broken converter');
  if (process.platform === 'win32' || target === 'darwin-x64') {
    const cmap = join(installed, process.platform === 'win32' ? 'poppler' : '', 'share/poppler/cMap/Adobe-Japan1/90ms-RKSJ-H');
    const originalMap = await readFile(cmap);
    await writeFile(cmap, 'invalid character map');
    assert.equal(await run(process.execPath, cli, { env: installedEnv }), 0, 'restore a broken Poppler character map');
    assert.deepEqual(await readFile(cmap), originalMap);
  }

  // The installed universal producer and marketplace copies resolve this
  // versioned directory outside their own package, even with no host tools.
  const check = join(scratch, 'verify.cjs');
  const fixtures = join(repo, 'tests/media/fixtures/library');
  await writeFile(check, `const fs = require('node:fs');
    const path = require('node:path');
    const { convertLibraryOutput } = require(process.argv[2]);
    (async () => {
      for (const [name, recipe, pdf] of [
        ['report.pdf', 'library-qpdf-v1', 'report.pdf'], ['page.tiff', 'library-image-sequence-v1'],
        ['sample.docx', 'library-office-pdf-v1', 'document.pdf'], ['sample.pptx', 'library-office-pdf-v1', 'slides.pdf'],
      ]) {
        const result = await convertLibraryOutput(fs.readFileSync(path.join(process.argv[3], name)), name);
        require('node:assert/strict').equal(result.recipe, recipe);
        if (pdf) fs.writeFileSync(pdf, result.bytes);
      }
    })().catch(e => { console.error(e); process.exitCode = 1; });`);
  assert.equal(await run(process.execPath, [check, join(source, 'plugin/scripts/library-producer.cjs'), fixtures],
    { env: installedEnv }), 0);
  const reader = process.platform === 'win32' ? join(installed, 'poppler/Library/bin/pdftotext.exe') : join(installed, 'bin/pdftotext');
  const extracted = join(scratch, 'report.txt');
  const reportPages = ['Searchable request', 'Acceptance evidence'];
  for (const [file, expected] of [
    [join(fixtures, 'report.pdf'), reportPages],
    ['report.pdf', reportPages],
    ['document.pdf', ['Request baseline', 'Second page']],
    ['slides.pdf', ['Initial scope', 'Acceptance evidence']],
  ]) {
    assert.equal(await run(reader, ['-layout', file, extracted], { env: installedEnv }), 0);
    const pages = (await readFile(extracted, 'utf8')).replace(/\f(?:\r?\n)?$/, '').split('\f').map(page => page.trim());
    assert.deepEqual(pages, expected, file);
  }
  assert.equal(await run(reader, ['-enc', 'UTF-8', '-layout', join(source, 'plugin/library-cmap-probe.pdf'), extracted], {
    env: installedEnv,
  }), 0);
  assert.equal((await readFile(extracted, 'utf8')).trim(), '日本語');
  console.log('Verified universal CLI checksum refusal, offline install, native PDF/TIFF conversion, DOCX/PPTX pages and Poppler text extraction.');
} finally { await rm(scratch, { recursive: true, force: true }); }
