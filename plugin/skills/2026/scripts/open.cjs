#!/usr/bin/env node
const { spawn, spawnSync } = require('node:child_process');
const { join, delimiter, dirname, isAbsolute, parse, relative, sep } = require('node:path');
const { homedir } = require('node:os');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { accessSync, constants, realpathSync, statSync } = require('node:fs');

const windows = process.platform === 'win32';
// Match bun-runner's explicit overrides, installer layouts and platform paths.
// Never use a bare command, a shell, or a project-local PATH entry for a tool
// that reads history outside the current workspace.
function installed(candidates) {
  const cwd = realpathSync(process.cwd());
  const project = cwd !== parse(cwd).root && cwd !== homedir();
  function inProject(path) {
    const dir = relative(cwd, dirname(path));
    return dir === '' || (project && !isAbsolute(dir) && dir !== '..' && !dir.startsWith('..' + sep));
  }
  for (const path of candidates) {
    if (!path || !isAbsolute(path) || inProject(path)) continue;
    try {
      const target = realpathSync(path);
      if (inProject(target) || !statSync(target).isFile()) continue;
      accessSync(target, constants.X_OK);
      return path;
    } catch {} // Missing, stale, or not executable. Try the next location.
  }
  return null;
}
function viaPath(name) {
  return (process.env.PATH || '')
    .split(delimiter)
    .map((dir) => dir.replace(/^"|"$/g, ''))
    .filter(isAbsolute)
    .map((dir) => join(dir, name));
}
function findBun() {
  const name = windows ? 'bun.exe' : 'bun';
  const root = (process.env.BUN_INSTALL || '').trim();
  return installed([
    (process.env.BUN || '').trim(),
    (process.env.BUN_PATH || '').trim(),
    root && join(root, 'bin', name),
    windows && root && join(root, 'bin', 'bun'),
    root && join(root, name),
    join(homedir(), '.bun', 'bin', name),
    ...(!windows ? ['/usr/local/bin/bun', '/opt/homebrew/bin/bun', '/home/linuxbrew/.linuxbrew/bin/bun'] : []),
    ...viaPath(name),
    // `npm install -g bun` puts only a .cmd shim on PATH. Run the executable
    // behind it: a shim would need a shell.
    ...(windows ? viaPath(join('node_modules', 'bun', 'bin', name)) : []),
  ]);
}

function launch(uri) {
  if (process.env.CMEM_REVIEW_NO_OPEN === '1' || process.env.SSH_CONNECTION || process.env.SSH_TTY || process.env.CI)
    return false;
  let cmd;
  if (process.platform === 'darwin') cmd = ['/usr/bin/open', uri.startsWith('file:') ? fileURLToPath(uri) : uri];
  else if (windows) {
    const system = process.env.SystemRoot || 'C:\\Windows';
    // Match browserOpenCommand. Explorer opens the local HTML, while
    // FileProtocolHandler hands a validated thread URL to the default browser.
    if (uri.startsWith('file:')) cmd = [installed([join(system, 'explorer.exe')]), fileURLToPath(uri)];
    else if (require('./announcement.cjs').destination(uri))
      cmd = [installed([join(system, 'System32', 'rundll32.exe')]), 'url.dll,FileProtocolHandler', uri];
  } else if (process.env.WAYLAND_DISPLAY || process.env.DISPLAY) cmd = [installed(viaPath('xdg-open')), uri];
  if (!cmd || !cmd[0]) return false;
  // Openers hand off and exit at once. If one hangs, give up after 5.5 s: the file link is printed either way.
  const res = spawnSync(cmd[0], cmd.slice(1), { stdio: 'ignore', timeout: 5500, windowsHide: true });
  return res.status === 0;
}
// One reporter for all launchers. Its private pipe only carries a fixed
// outcome. Do not wait for the network, give it the renderer's stdout or
// let a missing bundle, closed pipe or telemetry error break a local recap.
function startReport(bun, source, interactive, layout) {
  if (process.env.CI || process.env.CMEM_REVIEW_NO_OPEN === '1') return;
  try {
    const hook = join(__dirname, '..', '..', '..', 'scripts', 'hook-service.cjs');
    const child = spawn(bun, ['--no-env-file', hook, '--wrapped-command', source, ...(interactive ? ['interactive'] : []),
      ...(layout ? [layout] : [])], {
      cwd: __dirname, stdio: ['pipe', interactive ? 'pipe' : 'ignore', 'ignore'], detached: true, windowsHide: true,
    });
    child.on('error', () => {});
    child.stdin.on('error', () => {});
    child.unref();
    child.stdout?.on('error', () => {});
    return result => {
      try { child.stdin.end(result); } catch { child.stdout?.destroy(); return; }
      if (!interactive || result !== 'generated') { child.stdout?.destroy(); return; }
      return new Promise(resolve => {
        const timer = setTimeout(() => finish(''), 250);
        function finish(value) {
          clearTimeout(timer);
          child.stdout.destroy();
          resolve(value);
        }
        child.stdout.once('data', chunk => finish(chunk.toString().trim()));
        child.stdout.once('end', () => finish(''));
      });
    };
  } catch {}
}

async function main() {
  // Only the native helper can supply its assigned layout. Never look one
  // up for a legacy launch or pass the label to the renderer or browser.
  const layout = process.argv.length === 4 && process.argv[2] === '--from-panel' &&
    ['single', 'dual'].includes(process.argv[3]) ? process.argv[3] : undefined;
  let option = process.argv.length === 3 || layout ? process.argv[2] : '';
  const menu = option === '--menu';
  if (menu) {
    const { campaign } = require('./announcement.cjs');
    const post = campaign();
    if (!post || process.env.CMEM_REVIEW_NO_OPEN === '1')
      throw Error('The thread is unavailable. Run npx claude-mem@latest 2026 for your recap.');
    const action = await require('./menu.cjs').menu();
    if (action === 'cancel') return;
    if (action === 'thread') {
      if (campaign() !== post) throw Error('The thread is no longer available.');
      if (!launch(post)) console.log('Open the thread on X: ' + post);
      // The menu runs in Node. Reuse Bun's local stop writer without
      // generating a recap, reporting a dismissal or logging the link.
      try {
        const bun = findBun();
        if (bun && render(bun, '--dismiss').dismissed) return;
      } catch { /* the requested link stays available even if saving fails */ }
      console.warn('Could not stop Wrapped reminders. Try npx claude-mem@latest 2026 --dismiss.');
      return;
    }
    option = action === 'dismiss' ? '--dismiss' : '';
  }
  const bun = findBun();
  if (!bun)
    throw Error(
      'Claude-Mem needs Bun to read this device’s history. Repair the Claude-Mem installation and retry /2026.',
    );
  const source = menu ? 'menu' : option === '--from-panel' ? 'popup' :
    process.env.CMEM_REVIEW_SOURCE === 'cli' ? 'cli' : 'skill';
  const report = option === '--dismiss' ? undefined : startReport(bun, source,
    option !== '--with-titles' && !process.env.SSH_TTY && !process.env.SSH_CONNECTION &&
    (windows || process.platform === 'darwin' || Boolean(process.env.WAYLAND_DISPLAY || process.env.DISPLAY)), layout);
  let outcome;
  try {
    outcome = render(bun, option);
  } catch (error) {
    report?.('failed');
    throw error;
  }
  if (outcome.dismissed) {
    console.log('Wrapped announcements dismissed for this profile.');
    return;
  }
  const endpoint = await report?.(outcome.empty ? 'empty' : 'generated');
  show(outcome, endpoint);
}

function render(bun, option) {
  const args = ['--no-env-file', join(__dirname, 'review.mjs')];
  if (['--with-titles', '--dismiss', '--from-panel'].includes(option)) args.push(option);
  const sub = spawnSync(bun, args, {
    cwd: __dirname,
    encoding: 'utf8',
    // 300,000 memories took 2.2 s on an M-series Mac. 30 s leaves room for slow disks and still ends a hung read.
    timeout: 30000,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let outcome;
  try {
    outcome = JSON.parse(sub.stdout);
  } catch {
    throw Error('The local review could not finish. Check that Claude-Mem and Bun are up to date, then retry /2026.');
  }
  if (sub.status || (!outcome.uri && !(option === '--dismiss' && outcome.dismissed)))
    throw Error(outcome.error || 'Unable to create your local review.');
  return outcome;
}

// The saved report is always offline. Only a live, explicitly consented
// preview gets a temporary owner-only copy with a single loopback destination.
function livePreview(uri, endpoint) {
  const match = typeof endpoint === 'string' && /^http:\/\/127\.0\.0\.1:([0-9]{1,5})\/([0-9a-f-]{36})$/.exec(endpoint);
  if (!match || +match[1] > 65535 || +match[1] < 1) return uri;
  try {
    const fs = require('node:fs');
    const filename = fileURLToPath(uri);
    const dir = join(require('./profile.cjs').dataDir(), 'year-in-review');
    if (join(dir, 'Claude-Mem-2026.html') !== filename || !fs.lstatSync(dir).isDirectory() ||
        !fs.lstatSync(filename).isFile()) return uri;
    const html = fs.readFileSync(filename, 'utf8');
    const target = join(dir, '.live-' + match[2] + '.html');
    const preview = html.replace("connect-src 'none'", 'connect-src ' + new URL(endpoint).origin)
      .replace('</head>', '<meta name="local-actions" data-until="' + (Date.now() + 179000) + '" content="' + endpoint + '"></head>');
    fs.writeFileSync(target, preview, { flag: 'wx', mode: 0o600 });
    return pathToFileURL(target).href;
  } catch { return uri; }
}

function show(outcome, endpoint) {
  const uri = outcome.uri;
  const preview = livePreview(uri, endpoint);
  const open = launch(preview) || (preview !== uri && launch(uri));
  const msg = outcome.empty
    ? 'No memories are available for your 2026 recap in this profile. Check whether Claude-Mem saved memories in the profile where you worked.'
    : open
      ? 'Your 2026 recap is opening. Pick a card to share at the end.'
      : 'Your 2026 recap is ready. Pick a card to share at the end.';
  const post = require('./announcement.cjs').destination(outcome.post);
  console.log(msg + '\n[Claude-Mem 2026: Year in Review](<' + uri + '>)' +
    (post ? '\nEnjoyed Claude-Mem? [Support on X](' + post + ') · Reposting is optional.' : ''));
}
main().catch(e => {
  console.error(e.message);
  process.exitCode = 1;
});
