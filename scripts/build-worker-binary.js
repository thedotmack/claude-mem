#!/usr/bin/env node

import { execFileSync } from 'child_process';
import fs from 'fs';
import { join } from 'node:path';

const packageJson = JSON.parse(fs.readFileSync('package.json', 'utf-8'));
const version = packageJson.version;
const outDir = 'dist/binaries';
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

fs.mkdirSync(outDir, { recursive: true });

console.log(`Building Windows exe v${version}...`);

try {
  // Standalone deep queries execute the embedded runtime with BUN_BE_BUN.
  execFileSync('bun', ['scripts/build-native-worker.js', '--check-runtime'], { stdio: 'inherit' });
  // Rebuild the source graph even when this script is invoked directly. The
  // checked-in worker bundle alone cannot prove that recent source is shipped.
  execFileSync(npm, ['run', 'build'], { stdio: 'inherit', shell: process.platform === 'win32' });
  // Sharp's dynamically loaded native library is not a portable JS bundle.
  // Ship a host-installed sidecar, and resolve it from process.execPath.
  // https://sharp.pixelplumbing.com/install/#bundlers
  // https://bun.sh/docs/bundler#external
  execFileSync('bun', [
    'build', '--compile', '--minify', '--target=bun-windows-x64',
    // Bun disables runtime package.json resolution by default in executables;
    // enable it so the adjacent Sharp sidecar and its dependencies can load.
    // https://bun.com/docs/bundler/executables#automatic-config-loading
    '--compile-autoload-package-json',
    '--external', 'sharp', '--external', '@huggingface/transformers', '--external', 'onnxruntime-node',
    '--define', '__CMEM_MEDIA_STANDALONE__=true',
    // Compile the shipped CJS graph: Bun's independent TS/ESM bundling selects
    // a different Zod graph and fails before startup on Windows. The existing
    // esbuild output is already the user-facing, verified worker distribution.
    // The read-only context and work-view readers ship as extra embedded entrypoints
    // under their emitted JavaScript names (see ContextReadWorkerClient.getWorker and
    // WorkViewReadWorkerClient.getWorker).
    // The embedding host is also embedded. The worker copies it to its runtime
    // directory so it can be executed by the Bun CLI in another process.
    '--entry-naming', '[name].js',
    './plugin/scripts/worker-service.cjs',
    './plugin/scripts/context-read-worker.cjs',
    './plugin/scripts/work-view-read-worker.cjs',
    './plugin/scripts/embedding-host.cjs',
    '--outfile', `${outDir}/worker-service-v${version}-win-x64.exe`,
  ], { stdio: 'inherit' });
  if (process.platform === 'win32' && process.arch === 'x64') {
    const temporary = fs.mkdtempSync(join(outDir, 'stage-'));
    try {
      execFileSync('python', ['scripts/media/package-library-runtime.py', join(temporary, 'library-runtime')], { stdio: 'inherit' });
      fs.rmSync(join(outDir, 'library-runtime'), { recursive: true, force: true });
      fs.renameSync(join(temporary, 'library-runtime'), join(outDir, 'library-runtime'));
    } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
    fs.writeFileSync(join(outDir, 'README-media-runtime.txt'),
      'Keep the library-runtime directory beside the executable. Run media-smoke to verify the shipped Sharp decoder.\n');
  } else {
    console.log('Cross-compiled executable. Place library-runtime from the Windows x64 native distribution next to it.');
  }
  console.log(`\nBuilt: ${outDir}/worker-service-v${version}-win-x64.exe`);
} catch (error) {
  console.error('Failed to build Windows binary:', error.message);
  process.exit(1);
}
