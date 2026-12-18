'use strict';
// Shared by the Bun hook and the standalone review. Never consult a project's
// files, a remote flag service or an arbitrary link from the environment.
const fs = require('node:fs');
const { join } = require('node:path');
const { spawn } = require('node:child_process');
const { preferences } = require('./profile.cjs');
const day = 86400000;
const end = Date.parse('2027-01-13T08:00:00Z');
function destination(raw) {
  if (typeof raw !== 'string') return '';
  return /^https:\/\/x\.com\/Claude_Memory\/status\/[1-9][0-9]{0,19}$/.test(raw) ? raw : '';
}
function campaign(env = process.env, now = Date.now()) {
  if (env.CI || env.SSH_TTY || env.SSH_CONNECTION ||
      now >= end || now < Date.parse('2026-12-18T00:00:00Z')) return '';
  try {
    const post = destination(JSON.parse(fs.readFileSync(join(__dirname, 'launch.json'), 'utf8')).postUrl);
    return post && preferences(env).announcements ? post : '';
  } catch { return ''; }
}

// One ledger per local profile. Never modify the memory DB. The hook and
// renderer both run in Bun. No long-lived connections or network traffic.
function ledger(root, action) {
  const { Database } = require('bun:sqlite');
  const folder = join(root, 'year-in-review');
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(folder);
  if (!st.isDirectory() || (process.platform !== 'win32' && process.getuid && (st.uid !== process.getuid() || st.mode & 0o077))) return;
  const file = join(folder, 'announcements-2026.sqlite');
  if (fs.existsSync(file) && !fs.lstatSync(file).isFile()) return;
  const db = new Database(file, { create: true });
  try {
    // Allow a competing session one short write (25 ms), then skip instead of stalling startup.
    db.exec('PRAGMA busy_timeout=25; CREATE TABLE IF NOT EXISTS events(kind TEXT PRIMARY KEY, at INTEGER NOT NULL)');
    return db.transaction(() => action(db)).immediate();
  } finally { db.close(); }
}
function stop(root, now = Date.now()) {
  return ledger(root, db => db.run("INSERT OR IGNORE INTO events VALUES ('stop', ?)", now).changes === 1);
}
// Welcome → first eligible compact → day three → day seven. Skip missed
// reminders. A dismissal or successful recap permanently closes this campaign.
function next(events, compact, now) {
  if (now >= end || events.length >= 4 || events.some(e => e.kind === 'stop')) return '';
  if (!events.length) return compact ? '' : 'welcome';
  if (now - events.at(-1).at < day) return '';
  const age = now - events[0].at;
  const seen = kind => events.some(e => e.kind === kind);
  if (age >= 6 * day) return seen('final') ? '' : 'final';
  if (age >= 2 * day) return seen('discovery') ? '' : 'discovery';
  return compact && !seen('compact') ? 'compact' : '';
}
function due(db, compact, now) {
  return next(db.query('SELECT kind, at FROM events ORDER BY at').all(), compact, now);
}
function claim(root, compact, now) {
  return ledger(root, db => {
    const kind = due(db, compact, now);
    if (kind) db.run('INSERT INTO events VALUES (?, ?)', kind, now);
    return kind;
  });
}
// A background host can decline the panel after the hook has returned.
// Undo only our own reservation. Keep newer claims and permanent stops intact.
function releaseSkipped(root, kind, stamp) {
  if (!['welcome', 'compact', 'discovery', 'final'].includes(kind) || !Number.isSafeInteger(stamp)) return false;
  return ledger(root, db => db.run('DELETE FROM events WHERE kind=? AND at=?', kind, stamp).changes === 1);
}
function copy(kind, stats) {
  const count = stats.total.toLocaleString('en-US');
  const summary = count + (stats.total === 1 ? ' memory' : ' memories') + ' · ' +
    stats.active + (stats.active === 1 ? ' day' : ' days') + ' of building';
  const headline = kind === 'welcome' ? '🎁 Your 2026 CMEM Wrapped is ready.' :
    kind === 'discovery' ? 'Remember what you built this year?' : 'One last look at your 2026.';
  return { headline, summary };
}
const menuCommand = 'npx claude-mem@latest 2026 --menu';
function message(kind, stats, command, panel = false) {
  // The foreground window can change before a detached panel opens.
  if (panel) return '❄ Wrapped · ' + command + ' · ' + menuCommand;
  const { headline, summary } = copy(kind, stats);
  const options = 'Options → ' + menuCommand;
  if (kind === 'compact') return '❄ Wrapped · ' + summary.replace(/ of building$/, '') + ' → ' + command;
  return ['✳ ' + headline.replace(/^🎁 /, ''), summary, 'View recap → ' + command + ' · ' + options].join('\n');
}

// Never hold a session up for a large database. Let the renderer warm a
// private aggregate-only cache if this hook runs out of time.
async function statsFor(root, now) {
  const { dev, ino } = fs.statSync(join(root, 'claude-mem.db'));
  const key = dev + ':' + ino;
  const cached = () => ledger(root, db => {
    db.exec('CREATE TABLE IF NOT EXISTS stats(id INTEGER PRIMARY KEY, stamp INTEGER, profile TEXT, total INTEGER, active INTEGER, style INTEGER)');
    return db.query('SELECT total, active, style FROM stats WHERE id=1 AND profile=? AND stamp BETWEEN ? AND ?')
      .get(key, now - day, now);
  });
  const hit = cached();
  if (hit) return hit;
  // A one-minute lease prevents a startup burst spawning duplicate scans but recovers after a crash.
  const start = ledger(root, db => db.run("INSERT INTO stats(id,stamp) VALUES (2,?) ON CONFLICT(id) DO UPDATE SET stamp=excluded.stamp WHERE stamp < ?",
    now, now - 60000).changes);
  if (!start) return;
  const child = spawn(process.execPath, ['--no-env-file', join(__dirname, 'announcement-stats.mjs'), String(now)], {
    cwd: __dirname, stdio: 'ignore', detached: true, windowsHide: true,
    env: { ...process.env, CLAUDE_MEM_DATA_DIR: root },
  });
  await new Promise(resolve => {
    // Give small profiles 180 ms on first use. Larger scans finish off the hook's critical path.
    const timer = setTimeout(done, 180);
    function done() { clearTimeout(timer); child.unref(); resolve(); }
    child.once('error', done);
    child.once('exit', done);
  });
  return cached();
}
// Only offer a native panel for known foreground hosts. Do not assume
// integrated editors, multiplexers or remote sessions own the active window.
function panelHost(codex, env, platform = process.platform) {
  if (platform === 'win32') {
    if (codex && env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE === 'Codex Desktop') return 'Codex';
    if (!codex && env.CLAUDE_CODE_ENTRYPOINT === 'claude-desktop') return 'Claude';
    if (env.TMUX || env.STY || env.TERM_PROGRAM === 'vscode') return '';
    if (env.TERM_PROGRAM === 'WezTerm') return 'wezterm-gui';
    return env.WT_SESSION ? 'WindowsTerminal' : '';
  }
  const host = codex ? 'com.openai.codex' : 'com.anthropic.claudefordesktop';
  if (env.__CFBundleIdentifier === host || (codex
    ? env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE === 'Codex Desktop'
    : env.CLAUDE_CODE_ENTRYPOINT === 'claude-desktop')) return host;
  if (env.TMUX || env.STY) return '';
  switch (env.TERM_PROGRAM) {
    case 'Apple_Terminal': return 'com.apple.Terminal';
    case 'iTerm.app': return 'com.googlecode.iterm2';
    case 'ghostty': return 'com.mitchellh.ghostty';
    case 'WezTerm': return 'com.github.wez.wezterm';
    default: return '';
  }
}
async function offer(root, compact, codex) {
  if (!campaign() || !fs.existsSync(join(root, 'claude-mem.db'))) return '';
  if (!ledger(root, db => due(db, compact, Date.now()))) return '';
  const stats = await statsFor(root, Date.now());
  if (!stats || !stats.total || !stats.active) return '';
  const stamp = Date.now();
  const kind = claim(root, compact, stamp);
  if (!kind) return '';
  const command = codex ? '$claude-mem:2026' : '/2026';
  const host = panelHost(codex, process.env);
  if (['darwin', 'win32'].includes(process.platform) && host && preferences().panel) {
    const { headline, summary } = copy(kind, stats);
    const panel = spawn(process.execPath, ['--no-env-file', join(__dirname, 'announcement-panel.mjs'),
      host, command, headline.replace(/^🎁 /, ''), summary.replace(/ of building$/, ''), compact ? 'compact' : '', kind, String(stamp)], {
      cwd: __dirname, env: { ...process.env, CLAUDE_MEM_DATA_DIR: root }, detached: true, windowsHide: true, stdio: 'ignore',
    });
    panel.on('error', () => {
      try { releaseSkipped(root, kind, stamp); } catch {} // Preserve host output on a locked profile.
    });
    panel.unref();
    return message(kind, stats, command, true);
  }
  return message(kind, stats, command);
}
module.exports = { panelHost, destination, campaign, stop, next, claim, releaseSkipped, message, offer, ledger, end };
