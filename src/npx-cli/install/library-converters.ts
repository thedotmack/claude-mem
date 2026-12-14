// Explicit `install --library-converters` operation. Hooks invoke the native tools directly.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { npmPackagePluginDirectory } from '../utils/paths.js';
import { installLibraryDistribution } from './library-distribution.js';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { LIBRARY_NATIVE_TOOLS, libraryNativeTool, libraryRuntimeDirectory, type LibraryNativeTool } from '../../services/media/library-native-tools.js';

const run = promisify(execFile);

async function runs(command: string, args: string[]): Promise<boolean> {
  try {
    await run(command, args, { timeout: 10_000, windowsHide: true, killSignal: 'SIGKILL' });
    return true;
  } catch { return false; }
}
const characterMaps = 'Poppler character maps';
type MissingRequirement = LibraryNativeTool | typeof characterMaps;

async function missingTools(): Promise<MissingRequirement[]> {
  const probes = await Promise.all(LIBRARY_NATIVE_TOOLS.map(async tool =>
    await runs(libraryNativeTool(tool), [tool === 'pdftotext' ? '-v' : tool.startsWith('ff') ? '-version' : '--version']) ? null : tool));
  const missing: MissingRequirement[] = probes.filter((tool): tool is LibraryNativeTool => tool !== null);
  if (!missing.includes('pdftotext')) {
    // A version probe succeeds even when Poppler emits a blank page for a CID
    // font. This small PDF uses the external 90ms-RKSJ-H character map.
    const probe = join(npmPackagePluginDirectory(), 'library-cmap-probe.pdf');
    try {
      const { stdout, stderr } = await run(libraryNativeTool('pdftotext'), ['-enc', 'UTF-8', '-layout', probe, '-'],
        { timeout: 10_000, windowsHide: true, killSignal: 'SIGKILL' });
      if (stderr || stdout.trim() !== '日本語') missing.push(characterMaps);
    } catch { missing.push(characterMaps); }
  }
  return missing;
}

export async function provisionLibraryConverters(message: (text: string) => void): Promise<string[]> {
  let failedDistribution = false;
  try { await installLibraryDistribution(message); }
  catch (error) {
    failedDistribution = true;
    message('Library distribution installation failed: ' + (error instanceof Error ? error.message : String(error)));
  }
  const missing = await missingTools();
  const runtime = libraryRuntimeDirectory();
  if (runtime) {
    try { createRequire(join(runtime, 'package.json'))(join(runtime, 'node_modules', 'sharp')); }
    catch { return [...missing, 'sharp']; }
  }
  if (failedDistribution) return ['verified native distribution', ...missing];
  if (!missing.length) return [];
  message('Missing Library converters: ' + missing.join(', '));
  // Stock Unix pdftotext looks up encodings at its compiled-in system path.
  // Windows distributions carry these files next to the reader.
  if (runtime && (process.platform === 'win32' || missing.some(tool => tool !== characterMaps))) {
    message('Reinstall the native distribution to restore its Library converters.');
    return missing;
  }
  const pdf = missing.includes('qpdf');
  const text = missing.includes('pdftotext');
  const av = missing.includes('ffmpeg') || missing.includes('ffprobe');
  const office = missing.includes('soffice');
  const packages = [...(pdf ? ['qpdf'] : []), ...(av ? ['ffmpeg'] : [])];
  const maps = text || missing.includes(characterMaps);
  if (process.platform === 'linux') {
    if (text) packages.push('poppler-utils');
    if (maps) packages.push('poppler-data');
  } else if (maps) {
    // Homebrew's poppler formula supplies its data resource. Both Windows
    // package managers install the complete upstream distribution.
    packages.push('poppler');
  }
  const commands: string[][] = [];
  if (process.platform === 'darwin') {
    if (packages.length) commands.push(['brew', 'install', ...packages]);
    if (office) commands.push(['brew', 'install', '--cask', 'libreoffice']);
  } else if (process.platform === 'win32') {
    if (await runs('winget', ['--version'])) {
      for (const id of [...(pdf ? ['QPDF.QPDF'] : []), ...(maps ? ['oschwartz10612.Poppler'] : []), ...(av ? ['Gyan.FFmpeg'] : []), ...(office ? ['TheDocumentFoundation.LibreOffice'] : [])]) {
        commands.push(['winget', 'install', '--id', id, '--exact', '--silent', '--disable-interactivity',
          '--accept-package-agreements', '--accept-source-agreements']);
      }
    } else if (await runs('choco', ['--version'])) {
      commands.push(['choco', 'install', '--yes', '--no-progress', ...packages, ...(office ? ['libreoffice-fresh'] : [])]);
    }
  } else if (process.platform === 'linux') {
    if (existsSync('/usr/bin/apt-get')) {
      commands.push(['apt-get', 'update'], ['apt-get', 'install', '-y', '--no-install-recommends', ...packages,
        ...(office ? ['libreoffice-writer', 'libreoffice-impress', 'libreoffice-calc'] : [])]);
    } else if (existsSync('/sbin/apk')) {
      commands.push(['apk', 'add', ...packages, ...(office ? ['libreoffice'] : [])]);
    } else if (existsSync('/usr/bin/dnf')) {
      commands.push(['dnf', 'install', '-y', ...packages, ...(office ? ['libreoffice-writer', 'libreoffice-impress', 'libreoffice-calc'] : [])]);
    }
  }

  if (!commands.length) {
    message('Install the missing tools with the system package manager, then rerun claude-mem install --library-converters.');
    return missing;
  }
  const needsAdmin = process.platform === 'linux' && process.getuid?.() !== 0;
  for (const command of commands) {
    // Never read a sudo password. An ordinary desktop account receives the exact administrator command,
    // while noninteractive installations (including CI) can use privileges explicitly granted to sudo.
    const [binary, ...args] = needsAdmin ? ['sudo', '-n', ...command] : command;
    message('Provisioning Library converters with ' + command[0] + '…');
    try {
      await run(binary, args, { timeout: 600_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
    } catch {
      message('To provision these converters, run ' + commands.map(c => [...(needsAdmin ? ['sudo'] : []), ...c].join(' ')).join(' && '));
      break;
    }
  }
  // Verify the executables from this same login, including after MSI/WinGet has installed outside the inherited PATH.
  return missingTools();
}
