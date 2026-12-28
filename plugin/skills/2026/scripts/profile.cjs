'use strict';
// Shared by the Node menu, Bun renderer and hook. Match settingsTarget:
// a Claude-style env block with CLAUDE_MEM_* keys supersedes stale root keys.
const fs = require('node:fs');
const { homedir } = require('node:os');
const { join, resolve, isAbsolute } = require('node:path');
const isRecord = v => v && typeof v === 'object' && !Array.isArray(v);
class ReviewError extends Error {}

function settings(dir) {
  try {
    const cfg = JSON.parse(fs.readFileSync(join(dir, 'settings.json'), 'utf8').replace(/^\uFEFF/, ''));
    if (!isRecord(cfg)) throw Error();
    return isRecord(cfg.env) && Object.keys(cfg.env).some(k => k.startsWith('CLAUDE_MEM_')) ? cfg.env : cfg;
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw new ReviewError('Check your Claude-Mem settings file, then run /2026 again.');
  }
}

function dataDir(home = homedir(), env = process.env) {
  const base = join(home, '.claude-mem');
  const explicit = env.CLAUDE_MEM_DATA_DIR || settings(base).CLAUDE_MEM_DATA_DIR;
  if (!explicit) return base;
  if (typeof explicit !== 'string') throw new ReviewError('Check the Claude-Mem data folder setting.');
  if (explicit === '~') return home;
  if (explicit.startsWith('~/') || (process.platform === 'win32' && explicit.startsWith('~\\')))
    return join(home, explicit.slice(2));
  if (!isAbsolute(explicit)) throw new ReviewError('Set an absolute Claude-Mem data folder, then run /2026 again.');
  return resolve(explicit);
}

function preferences(env = process.env, home = homedir()) {
  try {
    const base = join(home, '.claude-mem');
    const root = dataDir(home, env);
    // An explicit opt-out in either location wins, including when settings
    // redirect the memory database to a different directory.
    const sources = [env, ...Array.from(new Set([base, root]), settings)];
    const enabled = key => !sources.some(source => /^(off|false|0)$/i.test(String(source[key]).trim()));
    return { announcements: enabled('CLAUDE_MEM_ANNOUNCEMENTS'), panel: enabled('CLAUDE_MEM_WRAPPED_PANEL') };
  } catch {
    // Don't promote anything when the user's preferences can't be read.
    return { announcements: false, panel: false };
  }
}

// Same folder as src/services/personal-ai/folder.ts: the environment, then the
// active settings file, then ~/personal-ai. It counts as started once me.md is there.
function personalAiStarted(env = process.env, home = homedir()) {
  try {
    const key = 'CLAUDE_MEM_PERSONAL_AI_DIR';
    let dir = String(env[key] ?? settings(dataDir(home, env))[key] ?? '').trim();
    if (dir === '~') dir = home;
    else if (dir.startsWith('~/') || (process.platform === 'win32' && dir.startsWith('~\\'))) dir = join(home, dir.slice(2));
    return fs.statSync(join(resolve(home, dir || 'personal-ai'), 'me.md')).isFile();
  } catch { return false; }
}
module.exports = { ReviewError, dataDir, preferences, personalAiStarted };
