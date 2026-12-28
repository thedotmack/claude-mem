import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { win32 } from 'node:path';

// A versioned CLI shipped in the Microsoft Store app, never a general
// fallback for a user's missing custom binary, npm shim or PATH entry.
const STORE_CLI = /^[a-z]:\\(?:Program Files\\)?WindowsApps\\OpenAI\.Codex_\d+\.\d+\.\d+\.\d+_(?:x64|arm64|x86)__2p2nqsd0c76g0\\app\\resources\\codex\.exe$/i;

function isFile(path: string): boolean {
  try { return statSync(path).isFile(); } catch { return false; }
}

export function isMissingStoreCli(path: string, stat: (path: string) => unknown = statSync): boolean {
  if (!STORE_CLI.test(path.replaceAll('/', '\\'))) return false;
  try { stat(path); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT'; }
}

export function storeCliFromPackageRoots(output: string, exists = isFile): string | null {
  for (const line of output.split(/\r?\n/)) {
    const candidate = line.trim() + '\\app\\resources\\codex.exe';
    if (STORE_CLI.test(candidate) && exists(candidate)) return candidate;
  }
  return null;
}

// Query the registered package for the current user. Never enumerate WindowsApps
// (it can contain removed versions), consult the caller's cwd or interpolate a path.
const QUERY = [
  "$ErrorActionPreference = 'Stop'",
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  "$manager = [Windows.Management.Deployment.PackageManager,Windows.Management.Deployment,ContentType=WindowsRuntime]::new()",
  "$packages = $manager.FindPackagesForUser('', 'OpenAI.Codex_2p2nqsd0c76g0')",
  'foreach ($p in $packages) { if (!$p.IsResourcePackage -and !$p.IsBundle) { [Console]::WriteLine($p.InstalledLocation.Path) } }',
].join('; ');

export function lookupWindowsStoreCodex(): string | null {
  if (process.platform !== 'win32') return null;
  const system = win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  try {
    const result = spawnSync(win32.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', QUERY],
      { encoding: 'utf8', windowsHide: true, timeout: 5000, cwd: system, maxBuffer: 64 * 1024 });
    if (result.status !== 0 || result.error) return null;
    return storeCliFromPackageRoots(result.stdout);
  } catch { /* Keep the original launch error if Windows cannot answer. */ }
  return null;
}
