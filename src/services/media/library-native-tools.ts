import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** A GUI application or installer process can retain the PATH it had before Homebrew/MSI/WinGet finished. */
export function libraryNativeTool(tool: 'qpdf' | 'ffmpeg' | 'ffprobe' | 'soffice'): string {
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
