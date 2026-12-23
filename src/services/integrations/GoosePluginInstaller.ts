/**
 * Opt-in Goose session capture.
 *
 * `npx claude-mem install --ide goose` stays memory search only. Recording a
 * Goose session copies this Open Plugin into Goose's user plugin directory,
 * and only when the person asks for capture.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MARKETPLACE_ROOT } from '../../shared/paths.js';

const PLUGIN_MARKER = path.join('scripts', 'hook-bridge.py');

export function gooseUserPluginDirectory(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  const root = env.GOOSE_PATH_ROOT?.trim() ?? '';
  const base = root && path.isAbsolute(root) ? root : home;
  return path.join(base, '.agents', 'plugins', 'claude-mem');
}

function packageRoots(): string[] {
  const roots: string[] = [];
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 8; depth++) {
    if (existsSync(path.join(dir, 'package.json'))) roots.push(dir);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  roots.push(MARKETPLACE_ROOT, process.cwd());
  return roots;
}

export function findGoosePluginSource(roots: string[] = packageRoots()): string | null {
  for (const root of roots) {
    const candidate = path.join(root, 'integrations', 'goose-plugin');
    if (existsSync(path.join(candidate, PLUGIN_MARKER))) return candidate;
  }
  return null;
}

export function isOwnedGoosePlugin(directory: string): boolean {
  const manifestPath = path.join(directory, '.plugin', 'plugin.json');
  if (!existsSync(path.join(directory, PLUGIN_MARKER)) || !existsSync(manifestPath)) return false;
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8')) as { name?: unknown };
    return manifest.name === 'claude-mem';
  } catch {
    return false;
  }
}

export function gooseCapturePluginInstalled(
  directory: string = gooseUserPluginDirectory(),
): boolean {
  return isOwnedGoosePlugin(directory);
}

/**
 * An update refreshes agents saved by browser setup. A direct `--ide goose`
 * install does not save that list, so an existing capture plugin would otherwise
 * stay on the old hooks. Search-only Goose installs are left alone.
 */
export function includeInstalledGooseCapture(selected: string[], captureInstalled: boolean): string[] {
  if (!captureInstalled || selected.includes('goose')) return selected;
  return [...selected, 'goose'];
}

function commandWorks(command: string, args: string[]): boolean {
  const result = spawnSync(command, args, { stdio: 'ignore' });
  return result.status === 0;
}

/** Hooks run as `sh -c` and call python3. Refuse capture when either is missing. */
export function gooseCaptureRuntimeProblem(
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (!commandWorks('python3', ['--version'])) {
    return 'Goose session capture needs python3 on PATH. Install Python 3, then run the capture install again.';
  }
  if (platform === 'win32' && !commandWorks('sh', ['-c', 'exit 0'])) {
    return 'Goose runs plugin hooks with sh. On Windows, start capture from a shell that has sh on PATH, such as Git Bash. Memory search still works without capture.';
  }
  return null;
}

function copyPluginTree(source: string, destination: string): void {
  cpSync(source, destination, {
    recursive: true,
    filter: (from) => {
      const base = path.basename(from);
      return base !== '__pycache__' && !base.endsWith('.pyc');
    },
  });
}

export function installGooseCapturePlugin(
  destination: string = gooseUserPluginDirectory(),
  source: string | null = findGoosePluginSource(),
): number {
  const problem = gooseCaptureRuntimeProblem();
  if (problem) {
    console.error(problem);
    return 1;
  }
  if (!source) {
    console.error('The Goose capture plugin is missing from this Claude-Mem install.');
    console.error('Re-run the install from a current package, or copy integrations/goose-plugin from a repository checkout.');
    return 1;
  }
  if (existsSync(destination) && !isOwnedGoosePlugin(destination)) {
    console.error(`Refusing to replace ${destination}: that folder is not the Claude-Mem Goose plugin.`);
    return 1;
  }

  const parent = path.dirname(destination);
  mkdirSync(parent, { recursive: true });
  const stage = mkdtempSync(path.join(parent, '.claude-mem-goose-'));
  const stagedPlugin = path.join(stage, 'claude-mem');
  try {
    copyPluginTree(source, stagedPlugin);
    if (!isOwnedGoosePlugin(stagedPlugin)) {
      throw new Error('Copied Goose plugin is incomplete.');
    }
    if (existsSync(destination)) rmSync(destination, { recursive: true, force: true });
    renameSync(stagedPlugin, destination);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Could not install the Goose capture plugin: ${message}`);
    return 1;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }

  console.log(`Installed the Goose capture plugin at ${destination}`);
  console.log('Restart Goose. Sessions are recorded only after this plugin is in place.');
  return 0;
}

export function uninstallGooseCapturePlugin(
  destination: string = gooseUserPluginDirectory(),
): number {
  if (!existsSync(destination)) return 1;
  if (!isOwnedGoosePlugin(destination)) {
    console.error(`Left ${destination} in place: that folder is not the Claude-Mem Goose plugin.`);
    return 1;
  }
  rmSync(destination, { recursive: true, force: true });
  const parent = path.dirname(destination);
  if (existsSync(parent) && readdirSync(parent).length === 0) rmSync(parent, { recursive: true, force: true });
  console.log(`Removed the Goose capture plugin from ${destination}`);
  return 0;
}
