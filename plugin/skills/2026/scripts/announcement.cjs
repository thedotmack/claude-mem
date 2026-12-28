'use strict';
// Shared by the Bun hook and the standalone review. Never consult a project's
// files, a remote flag service or an arbitrary link from the environment.
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createHash, randomInt, randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const campaigns = require('./campaigns.cjs');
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
// An older version checks its lease every two seconds. Give an open panel of
// its own time to close before another one takes the spot.
const handoverMs = 2600;

function recordStop(db, now) {
  const changed = db.run("INSERT OR IGNORE INTO events VALUES ('stop', ?)", now).changes === 1;
  if (db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='pending'").get())
    db.run('DELETE FROM pending WHERE id IN (1,2)');
  return changed;
}

// A recap ends reminders only after a successful save in review.mjs.
function endsReminders(choice) {
  return choice === 'dismiss' || choice === 'thread';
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

// Once on screen, only replacement or an explicit stop revokes this lease.
// Crossing a reminder boundary must never swallow a click.
function holds(db, attempt) {
  return db.query('SELECT token FROM pending WHERE id=1').get()?.token === attempt.token &&
    !db.query("SELECT 1 FROM events WHERE kind='stop'").get();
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

// One invitation: its own ledger, dates and words, and the limits both share.
// `yields` says when another campaign has the spot. `over` is the campaign
// whose spot this one takes.
function invitation(spec, { yields = () => false, over } = {}) {
  // The campaign's page while its dates last. Its launch file ships with the plugin.
  function address(now = Date.now()) {
    if (now >= spec.end || now < spec.start) return '';
    try { return spec.address(JSON.parse(fs.readFileSync(spec.launch, 'utf8'))); }
    catch { return ''; }
  }
  function campaign(env = process.env, now = Date.now()) {
    if (env.CI || env.SSH_TTY || env.SSH_CONNECTION) return '';
    const link = address(now);
    return link && preferences(env).announcements ? link : '';
  }
  // A campaign can be on while its invitation stays silent: another one has the
  // spot, or the person already has what it offers.
  function inviting() {
    return yields() || spec.unneeded?.() ? '' : campaign();
  }

  // One ledger per local profile. Never modify the memory DB. The hook and
  // renderer both run in Bun. No long-lived connections or network traffic.
  function ledger(root, action) {
    const { Database } = require('bun:sqlite');
    const folder = join(root, 'year-in-review');
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const st = fs.lstatSync(folder);
    if (!st.isDirectory() || (process.platform !== 'win32' && process.getuid && (st.uid !== process.getuid() || st.mode & 0o077))) return;
    const file = join(folder, spec.ledger);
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

  function stop(root, now = Date.now()) {
    return ledger(root, db => recordStop(db, now));
  }
  // Welcome → first eligible compact → day three → day seven. Skip missed
  // reminders. An explicit stop applies to the whole profile.
  function next(events, compact, now) {
    if (now >= spec.end || events.length >= 4 || events.some(e => e.kind === 'stop')) return '';
    if (!events.length) return 'welcome'; // A compact can recover a missed first startup.
    if (now - events.at(-1).at < day) return '';
    const age = now - events[0].at;
    const seen = kind => events.some(e => e.kind === kind);
    if (age >= 6 * day) return seen('final') ? '' : 'final';
    if (age >= 2 * day) return seen('discovery') ? '' : 'discovery';
    return compact && !seen('compact') ? 'compact' : '';
  }
  function due(db, compact, now) {
    return next(history(db), compact, now);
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
  // One spot on the screen. A version from before this campaign knows only the
  // other ledger, so hold the lease there too: its open panel closes, and no new
  // one starts. This touches the lease alone, never what was shown or dismissed.
  function takeSpot(root, attempt, now = Date.now()) {
    if (!over) return false;
    attempt.spot = true;
    return over().ledger(root, db => {
      pending(db, now);
      const other = db.query('SELECT token, stamp FROM pending WHERE id=1').get();
      if (other?.token !== attempt.token || Math.abs(other.stamp - now) >= 15000)
        db.run('INSERT OR REPLACE INTO pending VALUES (1,?,?)', attempt.token, now);
      return !!other && other.token !== attempt.token;
    });
  }
  function leaveSpot(root, attempt) {
    if (!attempt.spot) return;
    try { over().ledger(root, db => db.run('DELETE FROM pending WHERE id=1 AND token=?', attempt.token)); }
    catch { /* The lease expires. */ }
  }
  function maintain(root, attempt, visible, key) {
    const now = Date.now();
    const kept = ledger(root, db => {
      if (visible ? !holds(db, attempt) : !owns(db, attempt, now) || !currentProfile(root, key)) return false;
      db.run('UPDATE pending SET stamp=? WHERE id=1 AND ABS(stamp-?)>=15000', now, now);
      return true;
    });
    // A computer that slept can come back to an older version in the spot.
    if (kept) try { takeSpot(root, attempt, now); } catch { /* Tried again on the next tick. */ }
    return kept;
  }
  function release(root, attempt, failure, key) {
    leaveSpot(root, attempt);
    ledger(root, db => {
      const now = Date.now();
      if (failure && beforeDisplay.has(failure) && owns(db, attempt, now) && inviting() &&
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
      if (attempt && (kind !== attempt.kind || !inviting() ||
          preferences().panel !== attempt.panel || fallbackFor(db, kind, now) !== attempt.fallback)) return '';
      if (!currentProfile(root, key)) return '';
      db.run('INSERT INTO events VALUES (?, ?)', kind, now);
      db.run('DELETE FROM pending WHERE id IN (1,2)');
      return kind;
    });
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
  // The detached helper owns the reservation through the native result.
  async function deliver(root, compact, present, read = statsFor, handoff, onFailure) {
    if (!handoff && (!inviting() || !preferences().panel)) return 'suppressed';
    const attempt = handoff || reserve(root, compact, Date.now());
    if (!attempt) return 'unavailable';
    if (!attempt.token) return attempt.reason === 'in_flight' ? 'in_flight' : 'suppressed';
    let stats, failure;
    try {
      if (handoff && (!inviting() || !preferences().panel ||
          !ledger(root, db => owns(db, attempt, Date.now())))) return 'suppressed';
      if (spec.history) {
        try { stats = await read(root, Date.now(), 12000); }
        catch (error) { onFailure?.(statsReason(error)); return 'stats_failed'; }
        if (!stats) return 'stats_pending';
        if (!stats.total || !stats.active) return 'empty';
      }
      try { if (takeSpot(root, attempt)) await new Promise(resolve => setTimeout(resolve, handoverMs)); }
      catch { return 'in_flight'; } // Whether the spot is free is unknown, so leave it.
      if (!inviting() || !preferences().panel ||
          !ledger(root, db => owns(db, attempt, Date.now()) && currentProfile(root, stats?.key)))
        return 'suppressed';
      const { headline, line } = spec.panel(attempt.kind, compact, stats);
      let category, visible = false;
      const result = await present(headline, line,
        choice => {
          if (choice === 'shown') visible = true;
          return confirm(root, attempt, choice, Date.now());
        }, () => maintain(root, attempt, visible, stats?.key),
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
    if (!inviting()) return '';
    const command = codex ? spec.codex : spec.claude;
    const panelEnabled = preferences().panel;
    // Without its reporting bundle the panel couldn't start a Personal AI.
    const host = panelEnabled && ['darwin', 'win32'].includes(process.platform) &&
      (spec.history || (runner && fs.existsSync(runner))) ? panelHost(codex, process.env) : '';
    const note = (reason, category) => noteOnce(root, host, command, compact, reason, runner, consent, category);
    if (!fs.existsSync(spec.history ? join(root, 'claude-mem.db') : root)) {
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
      if (spec.history) {
        try { stats = await statsFor(root, Date.now(), Math.max(0, textDeadline - performance.now() - ledgerWaitMs), true); }
        catch (error) { note('stats_failed', statsReason(error)); return ''; }
        if (!inviting()) return '';
        if (!stats?.eligible && (!stats?.total || !stats.active)) { note(stats ? 'empty' : 'text_pending'); return ''; }
      }
      // An older panel in the spot closes within two seconds of losing it.
      try { takeSpot(root, attempt); } catch { note('in_flight'); return ''; }
      claimed = claim(root, compact, Date.now(), stats?.key, { ...attempt, panel: panelEnabled });
      if (!claimed) { note('suppressed'); return ''; }
      note(attempt.fallback ? 'fallback_offered' : 'text_only');
      return spec.message(claimed, stats, command, !!attempt.fallback, address());
    } finally {
      if (claimed) leaveSpot(root, attempt);
      else release(root, attempt);
    }
  }

  return { name: spec.name, spec, address, campaign, inviting, layoutFor, stop, next, claim, message: spec.message,
    offer, deliver, ledger, end: spec.end, finishStats };
}

// While the Personal AI campaign has its page and its dates last, it has the
// spot and Wrapped stays silent. /2026, its menu and its recap don't change.
const wrapped = invitation(campaigns.wrapped, { yields: () => !!personalAi.address() });
const personalAi = invitation(campaigns.personalAi, { over: () => wrapped });
// Each host command belongs to one campaign. Anything else is Wrapped's.
function forCommand(command) {
  return [campaigns.personalAi.claude, campaigns.personalAi.codex].includes(command) ? personalAi : wrapped;
}
module.exports = { ...wrapped,
  offer: (...args) => (personalAi.address() ? personalAi : wrapped).offer(...args),
  destination: raw => campaigns.wrapped.address({ postUrl: raw }),
  personalAi, forCommand, panelHost, endsReminders, statsKey, statsCode, supportsTextBudget: true };
