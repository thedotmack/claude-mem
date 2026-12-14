// Install and repair share this operation with the provision-only command used by marketplace installs.
// Hooks invoke the native tools directly. Package managers only run in the installer.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { libraryNativeTool } from '../../services/media/library-native-tools.js';

const run = promisify(execFile);
const tools = ['qpdf', 'ffmpeg', 'ffprobe', 'soffice'] as const;
type Tool = typeof tools[number];

async function runs(command: string, args: string[]): Promise<boolean> {
  try {
    await run(command, args, { timeout: 10_000, windowsHide: true, killSignal: 'SIGKILL' });
    return true;
  } catch { return false; }
}
async function missingTools(): Promise<Tool[]> {
  const probes = await Promise.all(tools.map(async tool =>
    await runs(libraryNativeTool(tool), [tool.startsWith('ff') ? '-version' : '--version']) ? null : tool));
  return probes.filter((tool): tool is Tool => tool !== null);
}

export async function provisionLibraryConverters(message: (text: string) => void): Promise<string[]> {
  const missing = await missingTools();
  if (!missing.length) return [];
  message('Missing Library converters: ' + missing.join(', '));
  const pdf = missing.includes('qpdf');
  const av = missing.includes('ffmpeg') || missing.includes('ffprobe');
  const office = missing.includes('soffice');
  const packages = [...(pdf ? ['qpdf'] : []), ...(av ? ['ffmpeg'] : [])];
  const commands: string[][] = [];
  if (process.platform === 'darwin') {
    if (packages.length) commands.push(['brew', 'install', ...packages]);
    if (office) commands.push(['brew', 'install', '--cask', 'libreoffice']);
  } else if (process.platform === 'win32') {
    if (await runs('winget', ['--version'])) {
      for (const id of [...(pdf ? ['QPDF.QPDF'] : []), ...(av ? ['Gyan.FFmpeg'] : []), ...(office ? ['TheDocumentFoundation.LibreOffice'] : [])]) {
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
