import { createHash } from 'node:crypto';
import {
  lstatSync, mkdirSync, readFileSync, readlinkSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ompAgentDir } from '../../services/integrations/OmpHooksInstaller.js';
import { writeTextFileAtomic } from '../../shared/atomic-json.js';
import { marketplaceDirectory } from '../../shared/claude-code-plugin-paths.js';
import { readTomlBooleanInTable } from '../../shared/codex-toml.js';
import { CODEX_PLUGIN_CONFIG_TABLE } from '../../shared/plugin-state.js';
import { checkInstalledRoot, readDisabledSkills } from '../../shared/skill-selection.js';

/** A legacy upgrade can predate saved agent selections. Only an explicit
 * registration qualifies, never the mere presence of Codex on the machine. */
export function hasEnabledCodexPlugin(): boolean {
  try {
    const config = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml');
    return readTomlBooleanInTable(readFileSync(config, 'utf8'), CODEX_PLUGIN_CONFIG_TABLE, 'enabled') === true;
  } catch {
    return false;
  }
}

// The full Claude, Grok Build and Qoder plugins already expose the skill.
// Cursor, Grok Bot, Cowork and OpenClaw have dedicated plugin entries.
// Avoid ~/.agents/skills: it collides with Grok Build's plugin command.
function clientRoots(home: string): Record<string, string> {
  const codex = process.env.CODEX_HOME || join(home, '.codex');
  const copilot = process.env.COPILOT_HOME || join(home, '.copilot');
  const config = process.platform === 'win32'
    ? process.env.APPDATA || join(home, 'AppData', 'Roaming')
    : process.env.XDG_CONFIG_HOME || join(home, '.config');
  return {
    'codex-cli': codex, t3code: codex,
    devin: join(config, 'devin'),
    opencode: process.env.OPENCODE_CONFIG_DIR || join(config, 'opencode'),
    'copilot-cli': copilot, 'copilot-vscode': copilot,
    kimi: join(home, '.kimi'), kiro: join(home, '.kiro'),
    windsurf: join(home, '.codeium', 'windsurf'),
    antigravity: join(home, '.gemini', 'config'),
    pi: process.env.PI_CODING_AGENT_DIR || join(home, '.pi', 'agent'),
    get omp() { return ompAgentDir(home); },
    hermes: process.env.HERMES_HOME || (process.platform === 'win32'
      ? join(process.env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'hermes')
      : join(home, '.hermes')),
  };
}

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
      readlinkSync(scripts) !== target) return;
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

export function reconcileReviewShortcuts(
  agents: readonly string[],
  warn: (message: string) => void,
  options: { uninstall?: boolean; home?: string } = {},
): string[] {
  const home = options.home ?? homedir();
  const roots = clientRoots(home);
  const plugin = resolve(marketplaceDirectory(), 'plugin');
  const skill = join(plugin, 'skills', '2026');
  const target = join(skill, 'scripts');
  const installed: string[] = [];
  try {
    const remove = options.uninstall || readDisabledSkills().has('2026');
    const selected = remove ? Object.keys(roots) : agents.filter(id => Object.hasOwn(roots, id));
    if (!selected.length) return [];
    let text: string | undefined;
    if (!remove) {
      checkInstalledRoot(plugin, 'Year in Review');
      if (!stat(join(plugin, 'skills'))?.isDirectory() || !stat(skill)?.isDirectory() ||
          !stat(join(skill, 'SKILL.md'))?.isFile() || !stat(target)?.isDirectory() ||
          !stat(join(target, 'open.cjs'))?.isFile()) throw Error('The installed 2026 skill is incomplete.');
      const body = readFileSync(join(skill, 'SKILL.md'), 'utf8');
      text = body + signature(body);
    }
    const seen = new Set<string>();
    const codex = join(home, '.codex');
    for (const id of selected) {
      try {
        let root = roots[id];
        // Devin also reads ~/.codex/skills. With two copies it replaces
        // /2026 with /devin:2026 and /codex:2026. Reuse the managed copy.
        if (!remove && id === 'devin' && roots['codex-cli'] === codex && ensureParent(home, codex, false) &&
            ownedShortcut(join(codex, 'skills', '2026'), target)) root = codex;
        if (seen.has(root)) continue;
        seen.add(root);
        if (!remove && ['codex-cli', 't3code'].includes(id) && stat(join(home, '.agents', 'skills', '2026'))) {
          throw Error('Kept your existing shared 2026 shortcut.');
        }
        if (!ensureParent(home, root, !remove)) continue;
        if (reconcile(root, target, text)) {
          installed.push(id);
          if (root === codex && roots.devin !== codex && ensureParent(home, roots.devin, false)) {
            reconcile(roots.devin, target);
          }
        }
      } catch (error) {
        warn(`2026 shortcut (${id}): ${error instanceof Error ? error.message : String(error)}` +
          (remove ? '' : ' Use npx claude-mem@latest 2026.'));
      }
    }
  } catch (error) {
    warn(`Could not update 2026 shortcuts. ${error instanceof Error ? error.message : String(error)}`);
  }
  return installed;
}
