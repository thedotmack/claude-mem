'use strict';
// Shared by the Bun hook and the standalone review. Never consult a project's
// files, a remote flag service or an arbitrary link from the environment.
const fs = require('node:fs');
const { join } = require('node:path');
const { randomInt, randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { preferences } = require('./profile.cjs');
const panelFailures = require('./panel-failures.json');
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
// Assign one anonymous local bucket per profile. Sharing the database across
// agents and the transaction with concurrent launches keeps the choice stable.
function layoutFor(root, draw = () => randomInt(2)) {
  return ledger(root, db => {
    db.exec('CREATE TABLE IF NOT EXISTS invitation_layout(id INTEGER PRIMARY KEY CHECK(id=1), single INTEGER NOT NULL CHECK(single IN (0,1)))');
    const existing = db.query('SELECT single FROM invitation_layout WHERE id=1').get();
    if (existing) return existing.single ? 'single' : 'dual';
    const single = draw();
    db.run('INSERT INTO invitation_layout VALUES (1,?)', single);
    return single ? 'single' : 'dual';
  });
}

function stop(root, now = Date.now()) {
  return ledger(root, db => db.run("INSERT OR IGNORE INTO events VALUES ('stop', ?)", now).changes === 1);
}
// Welcome → first eligible compact → day three → day seven. Skip missed
// reminders. A dismissal or successful recap permanently closes this campaign.
function next(events, compact, now) {
  if (now >= end || events.length >= 4 || events.some(e => e.kind === 'stop')) return '';
  if (!events.length) return 'welcome'; // A compact can recover a missed first startup.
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
// A lease serializes competing Claude and Codex windows. It never counts as
// a display. The helper renews while the owning window exists. Stale leases recover after a crash.
function pending(db, now) {
  db.exec('CREATE TABLE IF NOT EXISTS pending(id INTEGER PRIMARY KEY, token TEXT, stamp INTEGER)');
  return db.query('SELECT token FROM pending WHERE id=1 AND stamp BETWEEN ? AND ?').get(now - 75000, now)?.token;
}
function reserve(root, compact, now) {
  return ledger(root, db => {
    const kind = due(db, compact, now);
    if (!kind) return { reason: 'suppressed' };
    if (pending(db, now)) return { reason: 'in_flight' };
    const token = randomUUID();
    db.run('INSERT OR REPLACE INTO pending VALUES (1,?,?)', token, now);
    return { kind, token, compact };
  });
}
function owns(db, attempt, now) {
  return pending(db, now) === attempt.token && due(db, attempt.compact, now) === attempt.kind;
}
// Once on screen, only replacement or an explicit stop revokes this lease.
// Crossing a reminder boundary must never swallow a click.
function holds(db, attempt) {
  return db.query('SELECT token FROM pending WHERE id=1').get()?.token === attempt.token &&
    !db.query("SELECT 1 FROM events WHERE kind='stop'").get();
}
function maintain(root, attempt) {
  return ledger(root, db => {
    if (!holds(db, attempt)) return false;
    const now = Date.now();
    db.run('UPDATE pending SET stamp=? WHERE id=1 AND ABS(stamp-?)>=15000', now, now);
    return true;
  });
}
function release(root, attempt) {
  ledger(root, db => db.run('DELETE FROM pending WHERE id=1 AND token=?', attempt.token));
}
function confirm(root, attempt, choice, now) {
  return ledger(root, db => {
    // Dismissal always wins, even after sleep or a concurrent recap.
    if (!['dismiss','shown','thread','open'].includes(choice)) return false;
    if (choice === 'dismiss') {
      db.run("INSERT OR IGNORE INTO events VALUES ('stop', ?)", now);
      return true;
    }
    if (!holds(db, attempt)) return false;
    // Recorded when the panel appears, then again with its final result.
    db.run('INSERT OR IGNORE INTO events VALUES (?, ?)', attempt.kind, now);
    return true;
  });
}
// The hook line beside a native panel follows the reminder schedule on its own.
// A panel that never becomes visible must not repeat the line every session.
function claimLine(root, compact, now) {
  return ledger(root, db => {
    db.exec('CREATE TABLE IF NOT EXISTS lines(kind TEXT PRIMARY KEY, at INTEGER NOT NULL)');
    const kind = next(db.query('SELECT kind, at FROM lines ORDER BY at').all(), compact, now);
    if (kind) db.run('INSERT INTO lines VALUES (?, ?)', kind, now);
    return kind;
  });
}
// A text-only host counts its own message, never a native impression.
function claim(root, compact, now) {
  return ledger(root, db => {
    const kind = due(db, compact, now);
    if (pending(db, now)) return '';
    if (kind) db.run('INSERT INTO events VALUES (?, ?)', kind, now);
    return kind;
  });
}
function copy(kind, stats) {
  const count = stats.total.toLocaleString('en-US');
  const memories = count + (stats.total === 1 ? ' memory' : ' memories');
  const days = stats.active + (stats.active === 1 ? ' day' : ' days');
  const headline = {
    welcome: '🎁 Your 2026 CMEM Wrapped is ready.',
    compact: 'Remember day one?',
    discovery: 'You built more than you think.',
    final: 'One last trip down memory lane?',
  }[kind];
  const summary = kind === 'compact' ? headline + ' · ' + memories : memories + ' · ' + days + ' of building';
  return { headline, summary };
}
const menuCommand = 'npx claude-mem@latest 2026 --menu';
function message(kind, stats, command, panel = false) {
  // The foreground window can change before a detached panel opens.
  if (panel) return '❄ Wrapped · ' + command + ' · ' + menuCommand;
  const { headline, summary } = copy(kind, stats);
  const options = 'Options → ' + menuCommand;
  if (kind === 'compact') return '❄ Wrapped · ' + summary + ' → ' + command;
  return ['✳ ' + headline.replace(/^🎁 /, ''), summary, 'View recap → ' + command + ' · ' + options].join('\n');
}

function cachedStats(root, now) {
  const { dev, ino } = fs.statSync(join(root, 'claude-mem.db'));
  const key = dev + ':' + ino;
  return ledger(root, db => {
    db.exec('CREATE TABLE IF NOT EXISTS stats(id INTEGER PRIMARY KEY, stamp INTEGER, profile TEXT, total INTEGER, active INTEGER, style INTEGER)');
    return db.query('SELECT total, active, style FROM stats WHERE id=1 AND profile=? AND stamp BETWEEN ? AND ?')
      .get(key, now - day, now);
  });
}
// The native path runs entirely outside the hook. Only a text-only host
// needs an immediate answer; its slow scan still warms the next call.
async function statsFor(root, now, waitMs) {
  const cached = () => cachedStats(root, now);
  const hit = cached();
  if (hit) return hit;
  // A one-minute lease prevents a startup burst spawning duplicate scans but recovers after a crash.
  const start = ledger(root, db => db.run("INSERT INTO stats(id,stamp) VALUES (2,?) ON CONFLICT(id) DO UPDATE SET stamp=excluded.stamp WHERE stamp < ?",
    now, now - 60000).changes);
  if (!start) {
    // A preceding hook may still be warming this profile.
    for (let elapsed = 0; elapsed < waitMs; elapsed += 100) {
      await new Promise(resolve => setTimeout(resolve, 100));
      const warmed = cached();
      if (warmed) return warmed;
    }
    return;
  }
  const child = spawn(process.execPath, ['--no-env-file', join(__dirname, 'announcement-stats.mjs'), String(now)], {
    cwd: __dirname, stdio: 'ignore', detached: true, windowsHide: true,
    env: { ...process.env, CLAUDE_MEM_DATA_DIR: root },
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(done, waitMs);
    function done() { clearTimeout(timer); child.unref(); resolve(); }
    const failed = () => { clearTimeout(timer); child.unref(); reject(new Error('Stats unavailable')); };
    child.once('error', failed);
    child.once('exit', code => code === 0 ? done() : failed());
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
// The detached helper owns the reservation through the native result.
async function deliver(root, compact, present, read = statsFor) {
  if (!campaign() || !preferences().panel) return 'suppressed';
  const attempt = reserve(root, compact, Date.now());
  if (!attempt) return 'unavailable';
  if (!attempt.token) return attempt.reason;
  try {
    let stats;
    try { stats = await read(root, Date.now(), 12000); } catch { return 'stats_failed'; }
    if (!stats) return 'stats_pending';
    if (!stats.total || !stats.active) return 'empty';
    if (!campaign() || !preferences().panel || !ledger(root, db => owns(db, attempt, Date.now())))
      return 'suppressed';
    const { headline, summary } = copy(attempt.kind, stats);
    // A compact strip only has one line after the Wrapped label.
    const line = compact && (attempt.kind === 'discovery' || attempt.kind === 'final')
      ? headline : summary.replace(/ of building$/, '');
    return await present(headline.replace(/^🎁 /, ''), line,
      choice => confirm(root, attempt, choice, Date.now()), () => maintain(root, attempt));
  } finally {
    release(root, attempt);
  }
}

// Avoid a new reporting process on every session during a cooldown. No
// telemetry state is created for opt-outs, missing profiles or disabled campaigns.
function noteOnce(root, host, command, compact, reason, runner, consent, category) {
  try {
    if (!runner || !fs.existsSync(runner) || !consent?.()) return;
    const now = Date.now();
    if (!ledger(root, db => {
      db.exec('CREATE TABLE IF NOT EXISTS diagnostics(bucket TEXT PRIMARY KEY, stamp INTEGER)');
      const key = [command, compact ? 'compact' : 'startup', host, reason].join('|');
      return db.run('INSERT INTO diagnostics VALUES (?,?) ON CONFLICT(bucket) DO UPDATE SET stamp=excluded.stamp WHERE stamp < ?',
        key, now, now - day).changes;
    })) return;
    const report = spawn(process.execPath, ['--no-env-file', runner, '--wrapped-check',
      host, command, '', '', compact ? 'compact' : '', reason, ...(category ? [category] : [])], {
      cwd: __dirname, detached: true, windowsHide: true, stdio: 'ignore',
      env: { ...process.env, CLAUDE_MEM_DATA_DIR: root },
    });
    report.on('error', () => {});
    report.unref();
  } catch { /* Diagnostics never interfere with delivery. */ }
}
async function offer(root, compact, codex, runner, consent) {
  if (!campaign()) return '';
  const command = codex ? '$claude-mem:2026' : '/2026';
  const host = preferences().panel ? panelHost(codex, process.env) : '';
  const note = (reason, category) => noteOnce(root, host, command, compact, reason, runner, consent, category);
  if (!fs.existsSync(join(root, 'claude-mem.db'))) {
    if (fs.existsSync(root)) note('no_database');
    return '';
  }
  const gate = ledger(root, db => {
    const events = db.query('SELECT kind, at FROM events ORDER BY at').all();
    const now = Date.now();
    if (next(events, compact, now)) return 'ready';
    if (events.some(e => e.kind === 'stop')) return 'stopped';
    return events.length && now - events.at(-1).at < day ? 'cooldown' : 'not_due';
  });
  if (gate !== 'ready') { if (gate) note(gate); return ''; }
  if (['darwin', 'win32'].includes(process.platform) && host && preferences().panel) {
    // The detached helper computes counts locally without blocking startup.
    // The helper checks focus after computing stats and before painting.
    const entry = runner && fs.existsSync(runner) ? [runner, '--wrapped-panel'] : [join(__dirname, 'announcement-panel.mjs')];
    const failed = () => note('helper_failed', panelFailures.runnerSpawn);
    let panel;
    try {
      panel = spawn(process.execPath, ['--no-env-file', ...entry,
        host, command, '', '', compact ? 'compact' : '', 'prepare'], {
        // This can outlive an update, which deletes the plugin folder. Windows
        // refuses that while the folder is a running process's working directory.
        cwd: root, env: { ...process.env, CLAUDE_MEM_DATA_DIR: root }, detached: true, windowsHide: true, stdio: 'ignore',
      });
    } catch { failed(); }
    panel?.on('error', failed);
    panel?.unref();
    // Only include the menu when we already know there is a recap.
    const cached = cachedStats(root, Date.now());
    return cached?.total && cached.active && claimLine(root, compact, Date.now())
      ? message('welcome', cached, command, true) : '';
  }
  let stats;
  try { stats = await statsFor(root, Date.now(), 180); }
  catch { note('stats_failed'); return ''; }
  if (!campaign()) return '';
  if (!stats?.total || !stats.active) { note(stats ? 'empty' : 'text_pending'); return ''; }
  const kind = claim(root, compact, Date.now());
  note(kind ? 'text_only' : 'suppressed');
  return kind ? message(kind, stats, command) : '';
}
module.exports = { layoutFor, panelHost, destination, campaign, stop, next, claim, message, offer, deliver, ledger, end };
