'use strict';
// Shared by the Bun hook and the standalone review. Never consult a project's
// files, a remote flag service or an arbitrary link from the environment.
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createHash, randomInt, randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { preferences } = require('./profile.cjs');
const panelFailures = require('./panel-failures.json');
const statsFailures = require('./stats-failures.json');
const day = 86400000;
const fallbackLifetime = 6 * 3600000;
const beforeDisplay = new Set([
  panelFailures.runnerSpawn, panelFailures.nativeSpawn, panelFailures.wpfStart,
  panelFailures.wpfLoad, panelFailures.wpfLayout, panelFailures.wpfWindow,
]);
const ledgerWaitMs = 25;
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
    db.exec(`PRAGMA busy_timeout=${ledgerWaitMs}; CREATE TABLE IF NOT EXISTS events(kind TEXT PRIMARY KEY, at INTEGER NOT NULL)`);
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

function recordStop(db, now) {
  const changed = db.run("INSERT OR IGNORE INTO events VALUES ('stop', ?)", now).changes === 1;
  if (db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='pending'").get())
    db.run('DELETE FROM pending WHERE id IN (1,2)');
  return changed;
}
function stop(root, now = Date.now()) {
  return ledger(root, db => recordStop(db, now));
}
// A recap ends reminders only after a successful save in review.mjs.
function endsReminders(choice) {
  return choice === 'dismiss' || choice === 'thread';
}
// Welcome → first eligible compact → day three → day seven. Skip missed
// reminders. An explicit stop applies to the whole profile.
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
function history(db) {
  // Older hooks issued a separate menu line beside the panel. Count a
  // previously issued slot once, preserving the later of the two cooldowns.
  if (db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='lines'").get())
    return db.query(`SELECT kind, max(at) AS at FROM (
      SELECT kind, at FROM events UNION ALL SELECT kind, at FROM lines
    ) GROUP BY kind ORDER BY at`).all();
  return db.query('SELECT kind, at FROM events ORDER BY at').all();
}
function due(db, compact, now) {
  return next(history(db), compact, now);
}
// A lease serializes competing Claude and Codex windows. It never counts as
// a display. The helper renews while the owning window exists. Stale leases recover after a crash.
function pending(db, now) {
  db.exec('CREATE TABLE IF NOT EXISTS pending(id INTEGER PRIMARY KEY, token TEXT, stamp INTEGER)');
  return db.query('SELECT token FROM pending WHERE id=1 AND stamp BETWEEN ? AND ?').get(now - 75000, now)?.token;
}
// Row 1 is the only active owner. Row 2 is a short-lived request to use
// text for that same reminder, never evidence of a display or eligibility.
function fallbackFor(db, kind, now) {
  return db.query('SELECT stamp FROM pending WHERE id=2 AND token=? AND stamp>? AND stamp<=?')
    .get(kind, now - fallbackLifetime, now)?.stamp;
}
function reserve(root, compact, now, native = true, allowText = false) {
  return ledger(root, db => {
    const events = history(db);
    const kind = next(events, compact, now);
    if (!kind) {
      if (events.some(e => e.kind === 'stop')) return { reason: 'stopped' };
      return { reason: events.length && now - events.at(-1).at < day ? 'cooldown' : 'not_due' };
    }
    if (pending(db, now)) return { reason: 'in_flight' };
    const fallback = fallbackFor(db, kind, now);
    if (!fallback) db.run('DELETE FROM pending WHERE id=2');
    const text = !native || !!fallback;
    if (text && !allowText) return { reason: 'context_full' };
    const token = randomUUID();
    db.run('INSERT OR REPLACE INTO pending VALUES (1,?,?)', token, now);
    return { kind, token, compact, text, fallback };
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
function maintain(root, attempt, visible, key) {
  return ledger(root, db => {
    const now = Date.now();
    if (visible ? !holds(db, attempt) : !owns(db, attempt, now) || !currentProfile(root, key)) return false;
    db.run('UPDATE pending SET stamp=? WHERE id=1 AND ABS(stamp-?)>=15000', now, now);
    return true;
  });
}
function release(root, attempt, failure, key) {
  ledger(root, db => {
    const now = Date.now();
    if (failure && beforeDisplay.has(failure) && owns(db, attempt, now) && campaign() &&
        preferences().panel && currentProfile(root, key)) {
      db.run('INSERT OR REPLACE INTO pending VALUES (2,?,?)', attempt.kind, now);
    }
    db.run('DELETE FROM pending WHERE id=1 AND token=?', attempt.token);
  });
}
function confirm(root, attempt, choice, now) {
  return ledger(root, db => {
    // Dismissal always wins, even after sleep or a concurrent recap.
    if (!['dismiss','shown','thread','open'].includes(choice)) return false;
    if (choice !== 'dismiss' && !holds(db, attempt)) return false;
    if (endsReminders(choice)) {
      recordStop(db, now);
      return true;
    }
    // Recorded when the panel appears, then again with its final result.
    db.run('INSERT OR IGNORE INTO events VALUES (?, ?)', attempt.kind, now);
    db.run('DELETE FROM pending WHERE id=2');
    return true;
  });
}
// A text-only host counts its own message, never a native impression.
function claim(root, compact, now, key, attempt) {
  return ledger(root, db => {
    const kind = due(db, compact, now);
    const token = pending(db, now);
    if (!kind || token !== attempt?.token) return '';
    if (attempt && (kind !== attempt.kind || !campaign() ||
        preferences().panel !== attempt.panel || fallbackFor(db, kind, now) !== attempt.fallback)) return '';
    if (!currentProfile(root, key)) return '';
    db.run('INSERT INTO events VALUES (?, ?)', kind, now);
    db.run('DELETE FROM pending WHERE id IN (1,2)');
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
function message(kind, stats, command, fallback = false) {
  if (fallback && kind === 'compact') return '❄ 2026 · ' + command + ' · Hide → ' + menuCommand;
  if (stats.eligible && kind === 'compact') return '❄ Wrapped · Remember day one? → ' + command;
  if (stats.eligible) return '🎁 Your 2026 Claude-Mem Wrapped is ready. · View recap → ' + command +
    '\nOptions or hide permanently → ' + menuCommand;
  const { headline, summary } = copy(kind, stats);
  const options = (fallback ? '\nOptions or hide permanently → ' : ' · Options → ') + menuCommand;
  if (kind === 'compact') return '❄ Wrapped · ' + summary + ' → ' + command;
  return ['✳ ' + headline.replace(/^🎁 /, ''), summary, 'View recap → ' + command + options].join('\n');
}

// A commit can change only the WAL. Both empty and positive results must
// expire on a write, including a privacy marker or deletion. Keep only an
// opaque key for the files and the local calendar and temp-folder rules.
function statsKey(root) {
  const path = fs.realpathSync(join(root, 'claude-mem.db'));
  const stamp = st => [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':');
  const main = fs.statSync(path, { bigint: true });
  const wal = fs.statSync(path + '-wal', { bigint: true, throwIfNoEntry: false });
  return 'v2:' + createHash('sha256').update(JSON.stringify([
    stamp(main), wal?.size ? stamp(wal) : '', Intl.DateTimeFormat().resolvedOptions().timeZone, tmpdir(),
  ])).digest('hex');
}
// A privacy change can commit while waiting to acquire the ledger. Check
// again inside the final claim, before displaying or spending a reminder.
function currentProfile(root, key) {
  try { return key === undefined || statsKey(root) === key; }
  catch { return false; }
}

// Positive codes are private worker exits. Only the parent can observe a
// failed spawn. Never interpret process output or exception messages.
const statsReasons = new Map(Object.entries(statsFailures).map(([reason, code]) => [code, reason]));
function statsCode(error, historyFile = false) {
  // Missing packaged SQL or an absent launcher is not a missing profile.
  if (historyFile && error?.code === 'ENOENT') return statsFailures.history_missing;
  switch (error?.code) {
    case 'SQLITE_BUSY': case 'SQLITE_LOCKED': return statsFailures.database_busy;
    case 'SQLITE_CANTOPEN': case 'EACCES': case 'EPERM': return statsFailures.history_unavailable;
    default: return statsFailures.stats_unknown;
  }
}
class StatsFailure extends Error {
  constructor(code) { super('Stats unavailable'); this.code = code; }
}
function statsReason(error) {
  const code = error instanceof StatsFailure ? error.code : statsCode(error);
  return statsReasons.get(code) ?? statsReasons.get(statsFailures.stats_unknown);
}

// The cache lookup and scan reservation share a transaction. Row 1 holds
// the aggregate. Row 2 holds only the owner of a running scan, never a hit.
function statsState(root, now, acquire = false) {
  return ledger(root, db => {
    let key;
    try { key = statsKey(root); }
    catch (error) { throw new StatsFailure(statsCode(error, true)); }
    db.exec('CREATE TABLE IF NOT EXISTS stats(id INTEGER PRIMARY KEY, stamp INTEGER, profile TEXT, total INTEGER, active INTEGER, style INTEGER)');
    // A capture stamped at or just after the exclusive cutoff becomes
    // eligible as the clock advances, even without another write.
    const hit = db.query(`SELECT total, active, style FROM stats WHERE id=1 AND profile=? AND stamp BETWEEN ? AND ?
      AND (total>0 OR stamp>?)`).get(key, now - day, now, now - 5 * 60000);
    if (hit) return { hit: { ...hit, key } };
    // Older builds left a bare timestamp behind on completion. A missing
    // owner, a crash or a backwards clock must not block this profile.
    const scan = db.query('SELECT profile FROM stats WHERE id=2 AND profile IS NOT NULL AND stamp BETWEEN ? AND ?')
      .get(now - 60000, now);
    if (scan) return { pending: scan.profile, key };
    if (!acquire) return;
    const token = randomUUID();
    db.run('INSERT OR REPLACE INTO stats(id,stamp,profile) VALUES (2,?,?)', now, token);
    return { token, key };
  });
}
function finishStats(root, now, token, key, view) {
  ledger(root, db => {
    // A superseded helper must neither publish nor release its successor.
    if (!db.run('DELETE FROM stats WHERE id=2 AND stamp=? AND profile=?', now, token).changes || !view) return;
    db.run('INSERT OR REPLACE INTO stats VALUES (1, ?, ?, ?, ?, ?)',
      now, key, view.total, view.active, Number(!!view.style));
  });
}
// The native path runs entirely outside the hook. Only a text-only host
// needs an immediate answer; its slow scan still warms the next call.
async function statsFor(root, now, waitMs, text = false) {
  const until = performance.now() + waitMs;
  const state = statsState(root, now, true);
  if (!state?.token) {
    let current = state;
    while (current?.pending && performance.now() < until) {
      await new Promise(resolve => setTimeout(resolve, Math.min(100, until - performance.now())));
      current = statsState(root, Date.now());
    }
    return current?.hit;
  }
  const { token, key } = state;
  let eligible = false, child;
  try {
    child = spawn(process.execPath, ['--no-env-file', join(__dirname, 'announcement-stats.mjs'), String(now), token, key,
      ...(text ? ['text'] : [])], {
      cwd: root, stdio: text ? ['ignore', 'pipe', 'ignore'] : 'ignore', detached: true, windowsHide: true,
      env: { ...process.env, CLAUDE_MEM_DATA_DIR: root },
    });
    child.stdout?.once('data', chunk => { eligible = chunk.toString() === '1'; });
    child.stdout?.on('error', () => {});
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => done(true), Math.max(0, until - performance.now()));
      function done(ok, code) {
        clearTimeout(timer);
        child.stdout?.destroy();
        child.unref();
        if (ok) resolve();
        else reject(new StatsFailure(code));
      }
      child.once('error', () => done(false, child.pid ? statsFailures.stats_unknown : statsFailures.stats_spawn));
      child.once('exit', code => done(code === 0, code > 0 ? code : statsFailures.stats_unknown));
    });
  } catch (error) {
    // The process may have failed before it could run its own cleanup.
    finishStats(root, now, token);
    if (!child) throw new StatsFailure(statsFailures.stats_spawn);
    throw error;
  }
  const current = statsState(root, Date.now());
  // The scan can finish later. Never reuse a positive signal for another
  // database generation, a failed scan or a superseded lease.
  if (eligible && current?.pending === token && current.key === key) return { eligible: true, key };
  return current?.hit;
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
async function deliver(root, compact, present, read = statsFor, handoff, onFailure) {
  if (!handoff && (!campaign() || !preferences().panel)) return 'suppressed';
  const attempt = handoff || reserve(root, compact, Date.now());
  if (!attempt) return 'unavailable';
  if (!attempt.token) return attempt.reason === 'in_flight' ? 'in_flight' : 'suppressed';
  let stats, failure;
  try {
    if (handoff && (!campaign() || !preferences().panel ||
        !ledger(root, db => owns(db, attempt, Date.now())))) return 'suppressed';
    try { stats = await read(root, Date.now(), 12000); }
    catch (error) { onFailure?.(statsReason(error)); return 'stats_failed'; }
    if (!stats) return 'stats_pending';
    if (!stats.total || !stats.active) return 'empty';
    if (!campaign() || !preferences().panel ||
        !ledger(root, db => owns(db, attempt, Date.now()) && currentProfile(root, stats.key)))
      return 'suppressed';
    const { headline, summary } = copy(attempt.kind, stats);
    // A compact strip only has one line after the Wrapped label.
    const line = compact && (attempt.kind === 'discovery' || attempt.kind === 'final')
      ? headline : summary.replace(/ of building$/, '');
    let category, visible = false;
    const result = await present(headline.replace(/^🎁 /, ''), line,
      choice => {
        if (choice === 'shown') visible = true;
        return confirm(root, attempt, choice, Date.now());
      }, () => maintain(root, attempt, visible, stats.key),
      reason => { category = reason; });
    if (!visible && result === 'helper_failed') failure = category;
    return result;
  } finally {
    release(root, attempt, failure, stats?.key);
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
      cwd: root, detached: true, windowsHide: true, stdio: 'ignore',
      env: { ...process.env, CLAUDE_MEM_DATA_DIR: root },
    });
    report.on('error', () => {});
    report.unref();
  } catch { /* Diagnostics never interfere with delivery. */ }
}
async function offer(root, compact, codex, runner, consent, allowText = true) {
  const textDeadline = performance.now() + 180;
  if (!campaign()) return '';
  const command = codex ? '$claude-mem:2026' : '/2026';
  const panelEnabled = preferences().panel;
  const host = panelEnabled && ['darwin', 'win32'].includes(process.platform) ? panelHost(codex, process.env) : '';
  const note = (reason, category) => noteOnce(root, host, command, compact, reason, runner, consent, category);
  if (!fs.existsSync(join(root, 'claude-mem.db'))) {
    if (fs.existsSync(root)) note('no_database');
    return '';
  }
  const attempt = reserve(root, compact, Date.now(), !!host, allowText);
  if (!attempt?.token) { if (attempt) note(attempt.reason); return ''; }
  if (!attempt.text) {
    // The detached helper computes counts locally without blocking startup.
    // The helper checks focus after computing stats and before painting.
    const entry = runner && fs.existsSync(runner) ? [runner, '--wrapped-panel'] : [join(__dirname, 'announcement-panel.mjs')];
    const failed = () => {
      try { release(root, attempt, panelFailures.runnerSpawn); } catch { /* Lease expires after a crash. */ }
      note('helper_failed', panelFailures.runnerSpawn);
    };
    let panel;
    try {
      panel = spawn(process.execPath, ['--no-env-file', ...entry,
        host, command, '', '', compact ? 'compact' : '', 'prepare', attempt.token, attempt.kind], {
        // This can outlive an update, which deletes the plugin folder. Windows
        // refuses that while the folder is a running process's working directory.
        cwd: root, env: { ...process.env, CLAUDE_MEM_DATA_DIR: root }, detached: true, windowsHide: true, stdio: 'ignore',
      });
    } catch { failed(); }
    panel?.once('error', () => { if (!panel.pid) failed(); });
    panel?.unref();
    return '';
  }
  let claimed;
  try {
    let stats;
    // Charge the gate and scan to the same text budget. Leave one 25 ms
    // ledger wait to validate the result and claim the invitation.
    try { stats = await statsFor(root, Date.now(), Math.max(0, textDeadline - performance.now() - ledgerWaitMs), true); }
    catch (error) { note('stats_failed', statsReason(error)); return ''; }
    if (!campaign()) return '';
    if (!stats?.eligible && (!stats?.total || !stats.active)) { note(stats ? 'empty' : 'text_pending'); return ''; }
    claimed = claim(root, compact, Date.now(), stats.key, { ...attempt, panel: panelEnabled });
    if (!claimed) { note('suppressed'); return ''; }
    note(attempt.fallback ? 'fallback_offered' : 'text_only');
    return message(claimed, stats, command, !!attempt.fallback);
  } finally {
    if (!claimed) release(root, attempt);
  }
}
module.exports = { layoutFor, panelHost, destination, campaign, stop, endsReminders, next, claim, message, offer, deliver, ledger, end, statsKey, statsCode, finishStats, supportsTextBudget: true };
