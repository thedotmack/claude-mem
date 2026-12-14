import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { version } from '../../../package.json';
import { resolveDataDir } from '../../shared/data-dir.js';

export const LIBRARY_DISTRIBUTION_TARGET = process.platform + '-' + process.arch;
export const LIBRARY_DISTRIBUTION_VERSION = version;
export function installedLibraryRuntime(): string {
  return join(resolveDataDir(), 'native-library', version, LIBRARY_DISTRIBUTION_TARGET);
}

declare const __CMEM_MEDIA_STANDALONE__: boolean;

/** Native release archives put one complete toolchain next to the producer. A
 * missing file in that toolchain must surface as an asset failure, even on a
 * builder that also has a system copy installed. */
export function libraryRuntimeDirectory(): string | undefined {
  const directory = typeof __dirname === 'string' ? __dirname : dirname(fileURLToPath(import.meta.url));
  const candidates = [
    ...(typeof __CMEM_MEDIA_STANDALONE__ !== 'undefined' && __CMEM_MEDIA_STANDALONE__
      ? [join(dirname(process.execPath), 'library-runtime')] : []),
    join(directory, '..', 'library-runtime'), // plugin/scripts
    join(directory, '..', '..', 'plugin', 'library-runtime'), // dist/npx-cli and integration entrypoints
    ...(process.env.CLAUDE_PLUGIN_ROOT ? [join(process.env.CLAUDE_PLUGIN_ROOT, 'library-runtime')] : []),
    installedLibraryRuntime(),
  ];
  const packaged = candidates.find(path => existsSync(path));
  // A macOS npm tarball contains the signed app as an archive. Its expanded
  // runtime is published by the installer outside the npm-managed directory.
  if (process.platform === 'darwin' && packaged && existsSync(join(packaged, 'LibreOffice.app.tar'))) {
    const installed = installedLibraryRuntime();
    if (existsSync(join(installed, 'LibreOffice.app'))) return installed;
  }
  return packaged;
}

export const LIBRARY_NATIVE_TOOLS = ['qpdf', 'ffmpeg', 'ffprobe', 'soffice', 'pdftotext'] as const;
export type LibraryNativeTool = typeof LIBRARY_NATIVE_TOOLS[number];

export function packagedToolPath(runtime: string, tool: LibraryNativeTool): string {
  if (tool === 'soffice' && process.platform === 'win32') return join(runtime, 'office', 'program', 'soffice.com');
  if (tool === 'soffice' && process.platform === 'darwin') return join(runtime, 'LibreOffice.app', 'Contents', 'MacOS', 'soffice');
  if (tool === 'pdftotext' && process.platform === 'win32') return join(runtime, 'poppler', 'Library', 'bin', 'pdftotext.exe');
  return join(runtime, 'bin', process.platform === 'win32' ? tool + '.exe' : tool);
}

/** A GUI application or installer process can retain the PATH it had before Homebrew/MSI/WinGet finished. */
export function libraryNativeTool(tool: LibraryNativeTool): string {
  const runtime = libraryRuntimeDirectory();
  if (runtime) return packagedToolPath(runtime, tool);
  if (process.platform === 'darwin') {
    const candidates = tool === 'soffice'
      ? ['/Applications/LibreOffice.app/Contents/MacOS/soffice']
      : ['/opt/homebrew/bin', '/usr/local/bin'].map(directory => join(directory, tool));
    return candidates.find(path => existsSync(path)) ?? tool;
  }
  if (process.platform === 'win32') {
    const programFiles = process.env.ProgramFiles;
    if (programFiles && tool === 'soffice') {
      const path = join(programFiles, 'LibreOffice', 'program', 'soffice.com');
      if (existsSync(path)) return path;
    }
    const candidates: string[] = [];
    if (process.env.LOCALAPPDATA) candidates.push(join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'));
    if (programFiles) candidates.push(join(programFiles, 'WinGet', 'Links'));
    if (process.env.ChocolateyInstall) candidates.push(join(process.env.ChocolateyInstall, 'bin'));
    if (programFiles && tool === 'qpdf') {
      // The QPDF MSI uses a versioned installation directory.
      try {
        for (const entry of readdirSync(programFiles, { withFileTypes: true })) {
          if (entry.isDirectory() && /^qpdf(?:[ -][0-9.]+)?$/i.test(entry.name)) candidates.push(join(programFiles, entry.name, 'bin'));
        }
      } catch { /* Restricted accounts can still resolve a command on PATH. */ }
    }
    return candidates.map(dir => join(dir, tool + '.exe')).find(path => existsSync(path)) ?? tool;
  }
  return tool;
}
