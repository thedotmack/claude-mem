import { createHash } from 'node:crypto';
import {
  lstatSync, mkdirSync, readFileSync, readlinkSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { writeTextFileAtomic } from '../../shared/atomic-json.js';
import { readTomlBooleanInTable } from '../../shared/codex-toml.js';
import { CODEX_PLUGIN_CONFIG_TABLE } from '../../shared/plugin-state.js';
import { marketplaceDirectory } from '../../shared/claude-code-plugin-paths.js';
import { checkInstalledRoot, readDisabledSkills } from '../../shared/skill-selection.js';
import { logger } from '../../utils/logger.js';

const stat = (file: string) => lstatSync(file, { throwIfNoEntry: false });
const signature = (text: string) => '\n<!-- claude-mem 2026 ' + createHash('sha256').update(text).digest('hex') + ' -->\n';

function ensureParent(home: string, root: string, create: boolean): boolean {
  if (!isAbsolute(root)) throw Error('The client config path must be absolute.');
  const path = relative(home, root);
  // A client's explicit custom config root must already exist outside HOME.
  const custom = isAbsolute(path) || path.split(sep)[0] === '..';
  let dir = custom ? root : home;
  if (custom && !stat(dir)?.isDirectory()) return false;
  for (const part of [...(custom ? [] : path.split(sep)), 'skills']) {
    dir = join(dir, part);
    const current = stat(dir);
    if (!current) {
      if (!create) return false;
      mkdirSync(dir, { mode: 0o700 });
    } else if (!current.isDirectory()) {
      throw Error('The skills path is redirected or is not a directory.');
    }
  }
  return true;
}

function ownedShortcut(dir: string, target: string): string | undefined {
  const file = join(dir, 'SKILL.md');
  const scripts = join(dir, 'scripts');
  if (!stat(dir)?.isDirectory() || !stat(file)?.isFile() || !stat(scripts)?.isSymbolicLink() ||
      resolve(dir, readlinkSync(scripts)) !== target) return;
  const old = readFileSync(file, 'utf8');
  const body = old.slice(0, old.lastIndexOf('\n<!-- claude-mem 2026 '));
  return old === body + signature(body) ? old : undefined;
}

// Codex resolves a symlinked skill back to its plugin namespace, which
// breaks $2026. Keep a real SKILL.md but link only scripts to the durable
// marketplace. Node resolves open.cjs and its sibling assets there.
function reconcile(root: string, target: string, text?: string): boolean {
  const dir = join(root, 'skills', '2026');
  const file = join(dir, 'SKILL.md');
  const scripts = join(dir, 'scripts');
  const current = stat(dir);
  if (current) {
    const old = ownedShortcut(dir, target);
    if (!old) {
      if (text) throw Error('Kept your existing 2026 shortcut.');
      return false;
    }
    if (!text) {
      unlinkSync(file);
      unlinkSync(scripts);
      try { rmdirSync(dir); } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw e;
      }
      return false;
    }
    if (old !== text) writeTextFileAtomic(file, text);
  } else {
    if (!text) return false;
    mkdirSync(dir, { mode: 0o700 });
    try {
      symlinkSync(target, scripts, process.platform === 'win32' ? 'junction' : 'dir');
      try { writeFileSync(file, text, { flag: 'wx', mode: 0o600 }); }
      catch (e) { unlinkSync(scripts); throw e; }
    } catch (e) {
      try { rmdirSync(dir); } catch { /* Never remove other files. */ }
      throw e;
    }
  }
  return true;
}

/** The optional local alias must never prevent native plugin setup. */
export function syncCodexReviewShortcut(codexHome: string, remove = false, home = homedir()): boolean {
  const plugin = resolve(marketplaceDirectory(), 'plugin');
  const skill = join(plugin, 'skills', '2026');
  const target = join(skill, 'scripts');
  try {
    if (remove || readDisabledSkills().has('2026') ||
        stat(join(home, '.agents', 'skills', '2026')) || !stat(skill)) {
      if (ensureParent(home, codexHome, false)) reconcile(codexHome, target);
      return false;
    }
    checkInstalledRoot(plugin, 'Codex Year in Review');
    if (!stat(join(plugin, 'skills'))?.isDirectory() || !stat(skill)?.isDirectory() ||
        !stat(join(skill, 'SKILL.md'))?.isFile() || !stat(target)?.isDirectory() ||
        !stat(join(target, 'open.cjs'))?.isFile()) {
      throw Error('Incomplete Year in Review skill.');
    }
    const body = readFileSync(join(skill, 'SKILL.md'), 'utf8');
    return ensureParent(home, codexHome, true) && reconcile(codexHome, target, body + signature(body));
  } catch (error) {
    logger.warn('WORKER', 'Could not update the Codex $2026 shortcut', {
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

// Repair and browser setup can change skill selection without running Codex setup.
export function refreshCodexReviewShortcut(): void {
  const root = resolve(process.env.CODEX_HOME || join(homedir(), '.codex'));
  try {
    const config = join(root, 'config.toml');
    if (!stat(config)?.isFile()) return;
    const enabled = readTomlBooleanInTable(readFileSync(config, 'utf8'), CODEX_PLUGIN_CONFIG_TABLE, 'enabled');
    if (enabled !== undefined) syncCodexReviewShortcut(root, !enabled);
  } catch (error) {
    logger.warn('WORKER', 'Could not read Codex settings for the $2026 shortcut', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
