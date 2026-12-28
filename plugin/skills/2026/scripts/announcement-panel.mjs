import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir } from './review.mjs';
import profile from './profile.cjs';
import announcements from './announcement.cjs';
import failure from './panel-failures.json' with { type: 'json' };

// Detached from the hook. The panel can request just three fixed actions.
// No argument becomes a command, path, or URL. `openMine` starts a Personal AI
// and opens its page. It comes from the bundle that is already running, so it
// needs no npx and no second script.
export function showPanel(argv, onResult = () => false, onFailure, openMine, workerPort) {
  const announcement = announcements.forCommand(argv[1]);
  // Older launchers have already reserved their slot and pass the display text.
  if (argv[5] !== 'prepare') return present(announcement, argv, onResult, choice => {
    if (announcements.endsReminders(choice)) announcement.stop(dataDir());
    return true;
  });
  const compact = argv[4] === 'compact';
  const handoff = argv[6] ? { compact, token: argv[6], kind: argv[7] } : undefined;
  return announcement.deliver(dataDir(), compact, (heading, summary, confirm, renew, failed) =>
    present(announcement, [argv[0], argv[1], heading, summary, argv[4]], onResult, confirm, renew, category => {
      failed(category);
      onFailure?.(category);
    }, openMine, workerPort), undefined, handoff, onFailure);
}

// The film behind Watch: one YouTube id, in the page's own folder.
const ui = join(import.meta.dir, '..', '..', '..', 'ui', 'personal-ai');
export function filmId(file = join(ui, 'film.json')) {
  try {
    const { youtube } = JSON.parse(readFileSync(file, 'utf8'));
    return /^[\w-]{11}$/.test(youtube) ? youtube : '';
  } catch { return ''; }
}

// These are the only nonzero replies with a known pre-show stage. An unsigned
// script denied before execution, for example, cannot identify its own cause.
const startupFailures = new Map([
  ['failed load', failure.wpfLoad],
  ['failed layout', failure.wpfLayout],
  ['failed window', failure.wpfWindow],
]);
// `watched` is `thread` for a film that already played in the panel, so no page opens after it.
const actions = new Set(['open', 'dismiss', 'thread', 'watched', 'shown']);

// Only startup has a watchdog. Once visible, the same native window can
// hide and return for the owner's lifetime, including across long sleeps.
export function waitForPanel(start, alive, displayed, timeoutMs = 20000, requireStart = false) {
  return new Promise(resolve => {
    let child;
    try { child = start(); }
    catch { resolve({ category: failure.nativeSpawn }); return; }
    let text = '', first = true, visible = false, done = false, started = !requireStart, remaining = 257;
    const watchdog = setTimeout(() => stop({ category: failure.startupTimeout }), timeoutMs);
    const timer = setInterval(() => {
      try { if (!alive()) stop({ choice: 'superseded' }); }
      catch { /* Transient ledger contention is retried on the next tick. */ }
    }, 2000);
    function finish(result) {
      if (done) return;
      done = true;
      clearInterval(timer);
      clearTimeout(watchdog);
      // A broken stream after the first frame closes that impression. It
      // can neither authorize a button action nor erase evidence of display.
      resolve(visible && !actions.has(result.choice) ? { choice: 'shown' } : result);
    }
    function stop(result) {
      if (done) return;
      finish(result);
      try { child.kill(); } catch { /* Already exited. */ }
    }
    child.on('error', () => {
      if (!child.pid && first) finish({ category: failure.nativeSpawn });
      else stop({ category: failure.invalidReply });
    });
    child.once('close', code => {
      if (done) return;
      // The packaged Windows script cannot reach Show before receiving
      // permission on this pipe. A silent exit 1 before that point tells
      // us it never started rendering, without guessing why.
      if (!started) return finish({ category: code === 1 && first ? failure.wpfStart : failure.invalidReply });
      const choice = text.replace(/^visible\r?\n/, '').replace(/\r?\n$/, '');
      if (code !== 0) {
        const category = code === 1 && startupFailures.get(choice);
        return finish({ category: category || failure.earlyExit });
      }
      if (actions.has(choice) || ['not_foreground', 'no_window', 'skip'].includes(choice)) return finish({ choice });
      finish({ category: choice ? failure.invalidReply : failure.emptyReply });
    });
    if (!child.stdout || (requireStart && !child.stdin)) return stop({ category: failure.invalidReply });
    if (requireStart) child.stdin.on('error', () => stop({ category: failure.invalidReply }));
    child.stdout.on('error', () => stop({ category: failure.invalidReply }));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (done) return;
      // Accept one leading UTF-8 BOM and split CRLF markers. Bound the
      // buffer even if the child writes an arbitrarily large chunk.
      const from = first && chunk.startsWith('\uFEFF') ? 1 : 0;
      first = false;
      const part = chunk.slice(from, from + remaining);
      remaining -= part.length;
      text += part;
      if (!started) {
        if (/^ready\r?\n$/.test(text)) {
          // A stop or preference change can precede the first heartbeat.
          try { if (!alive()) return stop({ choice: 'superseded' }); }
          catch { return stop({ choice: 'superseded' }); }
          started = true;
          text = '';
          try { child.stdin.end('proceed\n'); }
          catch { stop({ category: failure.invalidReply }); }
        } else if (text.length > 7) stop({ category: failure.invalidReply });
        return;
      }
      if (!visible && /^visible\r?\n/.test(text)) {
        visible = true;
        clearTimeout(watchdog);
        try { displayed(); } catch { /* Analytics are optional. */ }
      }
      if (!remaining) stop({ category: failure.invalidReply });
    });
  });
}
async function present(announcement, argv, onResult, confirm, renew, onFailure, openMine, workerPort) {
  const { spec } = announcement;
  const post = announcement.inviting();
  const windows = process.platform === 'win32';
  if (!post || (process.platform !== 'darwin' && !windows)) return 'suppressed';
  const [host, command, headline, summary, compact] = argv;
  const root = dataDir();
  const active = () => profile.preferences().panel && announcement.ledger(root, db =>
    !db.query("SELECT 1 FROM events WHERE kind='stop'").get());
  if (!active()) return 'suppressed';

  // Old launchers keep their layout and remain outside the comparison.
  const layout = renew && spec.comparesLayouts ? announcement.layoutFor(root) : undefined;
  const look = spec.name === 'wrapped' ? [] : [spec.name];
  const film = spec.name === 'personal-ai' ? filmId() : '';
  const port = film && windows ? workerPort?.() : 0;
  // The helper never reads host keys. Windows uses its own system PowerShell
  // with normal script policy, without a project PATH or profile.
  const system = join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  const executable = windows ? join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe') : '/usr/bin/osascript';
  const args = windows
    ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-File', join(import.meta.dir, 'windows-panel.ps1'), '-ConfirmStart',
      '-ParentId', String(process.pid), '-Client', host, '-Headline', headline, '-Summary', summary, '-Layout', compact ? 'compact' : 'startup', ...(layout === 'single' ? ['-FocusRecap'] : []), ...look.flatMap(name => ['-Look', name]),
      ...(film && Number.isInteger(port) ? ['-Film', film, '-WorkerPort', String(port)] : [])]
    : ['-l', 'JavaScript', join(import.meta.dir, 'desktop-panel.js'), host, command, headline, summary, compact, '',
      join(import.meta.dir, '..', 'assets', spec.mark), layout || 'dual', String(process.pid), ...look,
      ...(film ? [film, join(ui, 'film.html')] : [])];
  const alive = () => announcement.inviting() === post && profile.preferences().panel &&
    (renew ? renew() : active());
  let visible = false;
  const { choice: said, category } = await waitForPanel(() => spawn(executable, args, {
    // Never sit in the plugin folder: Windows cannot delete a working
    // directory in use, so an open panel would fail every update.
    cwd: root, windowsHide: true, stdio: [windows ? 'pipe' : 'ignore', 'pipe', 'ignore'],
  }), alive, () => {
    visible = true;
    // The panel can stay open for days. Use up the reminder now, so a restart
    // that ends the helper early cannot bring the same invitation back.
    try { confirm('shown'); } catch { /* the final result records it */ }
    onResult('visible', layout);
  }, 20000, windows);
  // A competing recap, campaign expiry or a replaced reservation can
  // retire the window without native output. Finalize a visible panel
  // once, without reopening anything or overriding a newer profile stop.
  const choice = said === 'watched' ? 'thread' : said;
  const retire = reason => {
    const prefs = profile.preferences();
    if (!visible || !prefs.panel || !prefs.announcements) return reason;
    try { onResult('shown', layout); } catch { /* optional reporting */ }
    return 'visible';
  };
  if (!active() || announcement.campaign() !== post) return retire('suppressed');
  if (category) {
    onFailure?.(category);
    return 'helper_failed';
  }
  if (choice === 'skip') return 'not_visible';
  if (!actions.has(choice)) return choice;
  if (!confirm(choice)) return retire('superseded');
  // A failed telemetry handoff cannot block any of the three actions.
  let attributed = false;
  try { attributed = onResult(choice, layout); } catch { /* local actions still work */ }
  const openPost = () => {
    if (process.env.CMEM_REVIEW_NO_OPEN === '1') return;
    // Match the CLI opener budget so a stuck browser handoff cannot hold the helper.
    spawnSync(windows ? join(system, 'rundll32.exe') : '/usr/bin/open',
      windows ? ['url.dll,FileProtocolHandler', post] : [post],
      { cwd: root, stdio: 'ignore', windowsHide: true, timeout: 5500 });
  };
  if (said === 'thread') openPost();
  if (choice === 'open' && spec.name === 'personal-ai') {
    // When it can't start, the campaign page is better than a dead button.
    if (!await openMine?.()) openPost();
  } else if (choice === 'open') {
    // Cover the 30 s renderer and 5.5 s browser handoff plus process startup.
    spawnSync(process.execPath, ['--no-env-file', join(import.meta.dir, 'open.cjs'),
      ...(attributed ? ['--from-panel'] : []),
      ...(attributed && (layout === 'single' || layout === 'dual') ? [layout] : [])], {
      cwd: import.meta.dir, windowsHide: true, stdio: 'ignore', timeout: 40000, env: { ...process.env, BUN: process.execPath },
    });
  }
  return 'visible';
}

if (import.meta.main) Promise.resolve(showPanel(process.argv.slice(2))).catch(() => {});
