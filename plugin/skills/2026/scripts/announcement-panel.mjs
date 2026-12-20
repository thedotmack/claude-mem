import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { dataDir } from './review.mjs';
import profile from './profile.cjs';
import announcement from './announcement.cjs';

// Detached from the hook. The panel can request just three fixed actions.
// No argument becomes a command, path, or URL.
export function showPanel(argv, onResult = () => false) {
  // Older launchers have already reserved their slot and pass the display text.
  if (argv[5] !== 'prepare') return present(argv, onResult, choice => {
    if (choice === 'dismiss') announcement.stop(dataDir());
    return true;
  });
  return announcement.deliver(dataDir(), argv[4] === 'compact', (heading, summary, confirm, renew) =>
    present([argv[0], argv[1], heading, summary, argv[4]], onResult, confirm, renew));
}

// Only startup has a watchdog. Once visible, the same native window can
// hide and return for the owner's lifetime, including across long sleeps.
function waitForPanel(executable, args, alive, displayed) {
  return new Promise(resolve => {
    const child = spawn(executable, args, {
      // Never sit in the plugin folder: Windows cannot delete a working
      // directory in use, so an open panel would fail every update.
      cwd: dataDir(), windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    });
    let text = '', visible = false;
    const watchdog = setTimeout(() => { if (!visible) child.kill(); }, 20000);
    const timer = setInterval(() => {
      try { if (!alive()) child.kill(); }
      catch { /* Transient ledger contention is retried on the next tick. */ }
    }, 2000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      text += chunk;
      if (!visible && /^visible\r?\n/.test(text)) {
        visible = true;
        clearTimeout(watchdog);
        try { displayed(); } catch { /* Analytics are optional. */ }
      }
      if (text.length > 256) child.kill();
    });
    function finish(code) {
      clearInterval(timer);
      clearTimeout(watchdog);
      resolve(code === 0 ? text.replace(/^visible\r?\n/, '').trim() : '');
    }
    child.on('error', () => finish(-1));
    child.once('close', finish);
  });
}
async function present(argv, onResult, confirm, renew) {
  const post = announcement.campaign();
  const windows = process.platform === 'win32';
  if (!post || (process.platform !== 'darwin' && !windows)) return 'suppressed';
  const [host, command, headline, summary, compact] = argv;
  const root = dataDir();
  const active = () => profile.preferences().panel && announcement.ledger(root, db =>
    !db.query("SELECT 1 FROM events WHERE kind='stop'").get());
  if (!active()) return 'suppressed';

  // Old launchers keep their layout and remain outside the comparison.
  const layout = renew ? announcement.layoutFor(root) : undefined;
  // The helper never reads host keys. Windows uses its own system PowerShell
  // with normal script policy, without a project PATH or profile.
  const system = join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  const executable = windows ? join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe') : '/usr/bin/osascript';
  const args = windows
    ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-File', join(import.meta.dir, 'windows-panel.ps1'),
      '-ParentId', String(process.pid), '-Client', host, '-Headline', headline, '-Summary', summary, '-Layout', compact ? 'compact' : 'startup', ...(layout === 'single' ? ['-FocusRecap'] : [])]
    : ['-l', 'JavaScript', join(import.meta.dir, 'desktop-panel.js'), host, command, headline, summary, compact, '',
      join(import.meta.dir, '..', 'assets', 'winter-mark.json'), layout || 'dual', String(process.pid)];
  const alive = () => announcement.campaign() === post && profile.preferences().panel &&
    (renew ? renew() : active());
  let visible = false;
  const result = await waitForPanel(executable, args, alive, () => {
    visible = true;
    // The panel can stay open for days. Use up the reminder now, so a restart
    // that ends the helper early cannot bring the same invitation back.
    try { confirm('shown'); } catch { /* the final result records it */ }
    onResult('visible', layout);
  });
  // A competing recap, campaign expiry or a replaced reservation can
  // retire the window without native output. Finalize a visible panel
  // once, without reopening anything or overriding a newer profile stop.
  const retire = reason => {
    const prefs = profile.preferences();
    if (!visible || !prefs.panel || !prefs.announcements) return reason;
    try { onResult('shown', layout); } catch { /* optional reporting */ }
    return 'visible';
  };
  if (!active() || announcement.campaign() !== post) return retire('suppressed');
  const choice = result || (visible ? 'shown' : '');
  if (choice === 'not_foreground' || choice === 'no_window') return choice;
  if (choice === 'skip') return 'not_visible';
  if (!['open', 'dismiss', 'thread', 'shown'].includes(choice)) return 'helper_failed';
  if (!confirm(choice)) return retire('superseded');
  // A failed telemetry handoff cannot block any of the three actions.
  let attributed = false;
  try { attributed = onResult(choice, layout); } catch { /* local actions still work */ }
  if (choice === 'thread' && process.env.CMEM_REVIEW_NO_OPEN !== '1') {
    // Match the CLI opener budget so a stuck browser handoff cannot hold the helper.
    spawnSync(windows ? join(system, 'rundll32.exe') : '/usr/bin/open',
      windows ? ['url.dll,FileProtocolHandler', post] : [post],
      { cwd: import.meta.dir, stdio: 'ignore', windowsHide: true, timeout: 5500 });
  }
  if (choice === 'open') {
    // Cover the 30 s renderer and 5.5 s browser handoff plus process startup.
    spawnSync(process.execPath, ['--no-env-file', join(import.meta.dir, 'open.cjs'),
      ...(attributed ? ['--from-panel'] : [])], {
      cwd: import.meta.dir, windowsHide: true, stdio: 'ignore', timeout: 40000, env: { ...process.env, BUN: process.execPath },
    });
  }
  return 'visible';
}

if (import.meta.main) Promise.resolve(showPanel(process.argv.slice(2))).catch(() => {});
