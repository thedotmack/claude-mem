import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, mkdirSync, mkdtempSync, openSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../scripts/worker-logs.cjs', import.meta.url));
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'worker-snapshot-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'logs'));
  const file = join(dir, 'logs', `claude-mem-${new Date().toISOString().slice(0, 10)}.log`);
  return { dir, file, env: { ...process.env, CLAUDE_MEM_DATA_DIR: dir } };
}

test('streams a single oversized snapshot entry under a constrained heap', t => {
  const { dir, file, env } = fixture(t);
  const chunk = Buffer.alloc(1024 * 1024, 'a');
  for (let i = 0; i < 32; i++) appendFileSync(file, chunk);
  const output = join(dir, 'out');
  const fd = openSync(output, 'w');
  try {
    const result = spawnSync('node', ['--max-old-space-size=16', script], { env, stdio: ['ignore', fd, 'pipe'] });
    assert.equal(result.status, 0, String(result.stderr));
  } finally { closeSync(fd); }
  assert.equal(statSync(output).size, statSync(file).size);
});

test('emits exactly the last 50 lines and preserves an unterminated multibyte sequence', t => {
  const { file, env } = fixture(t);
  const rows = Array.from({ length: 60 }, (_, i) => `row${i}\n`);
  const partial = Buffer.from([0xe2, 0x82]);
  writeFileSync(file, Buffer.concat([Buffer.from(rows.join('')), partial]));
  const result = spawnSync('node', [script], { env });
  assert.equal(result.status, 0);
  assert.deepEqual(result.stdout, Buffer.concat([Buffer.from(rows.slice(-49).join('')), partial]));
});

test('reads data appended just before watcher registration without waiting for another write', async t => {
  const { dir, file, env } = fixture(t);
  writeFileSync(file, 'before');
  const preload = join(dir, 'registration.cjs');
  writeFileSync(preload, `const fs = require('node:fs'), watch = fs.watch;
let appended = false;
fs.watchFile = () => { throw Error('unexpected polling'); };
fs.watch = function(path, ...args) {
  if (!appended) { appended = true; fs.appendFileSync(process.env.OWNED_LOG, ' and after'); }
  return watch.call(this, path, ...args);
};`);
  const child = spawn('node', ['--require', preload, script, '--follow'], { env: { ...env, OWNED_LOG: file } });
  const exit = once(child, 'exit');
  let stdout = '';
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('watcher did not catch up')), 3000);
      child.stdout.on('data', chunk => {
        stdout += chunk;
        if (stdout.includes('after')) { clearTimeout(timer); resolve(); }
      });
    });
    assert.equal(stdout, 'before and after');
  } finally { child.kill(); await exit; }
});

// Use the actual OS watcher for directory replacement; the preload signals
// that registration and the initial catch-up are complete, not just stdout.
test('rearms after the logs directory is renamed and recreated', async t => {
  const { dir, file, env } = fixture(t);
  writeFileSync(file, 'before\n');
  const preload = join(dir, 'ready.cjs');
  writeFileSync(preload, `const fs = require('node:fs'), stat = fs.fstatSync, watch = fs.watch, path = require('node:path');
fs.watch = function(target, options, callback) {
  if (typeof options === 'function') { callback = options; options = {}; }
  return watch.call(this, target, options, (event, name) => {
    callback(event, name);
    const logs = path.join(process.env.CLAUDE_MEM_DATA_DIR, 'logs');
    if (target === process.env.CLAUDE_MEM_DATA_DIR && fs.existsSync(logs) && !fs.existsSync(process.env.OWNED_LOG)) process.stderr.write('EMPTY_REPLACEMENT\\n');
  });
};
let count = 0;
fs.watchFile = () => { throw Error('unexpected polling'); };
fs.fstatSync = function(...args) {
  const result = stat.apply(this, args);
  if (++count === 2) process.stderr.write('READY\\n');
  return result;
};`);
  const child = spawn('node', ['--require', preload, script, '--follow'], { env: { ...env, OWNED_LOG: file } });
  const exit = once(child, 'exit');
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const wait = async predicate => {
    const end = Date.now() + 2500;
    while (!predicate()) {
      if (Date.now() > end) throw Error(JSON.stringify({ stdout, stderr }));
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };
  try {
    await wait(() => stdout === 'before\n' && stderr.includes('READY'));
    renameSync(join(dir, 'logs'), join(dir, 'old-logs'));
    mkdirSync(join(dir, 'logs'));
    await wait(() => stderr.includes('EMPTY_REPLACEMENT'));
    writeFileSync(file, 'replacement\n');
    await wait(() => stdout.includes('replacement\n'));
    appendFileSync(file, 'live\n');
    await wait(() => stdout.includes('live\n'));
    assert.equal(stdout, 'before\nreplacement\nlive\n');
  } finally { child.kill(); await exit; }
});

test('macOS file subscription catches an append while directory notifications are unavailable', async t => {
  const { dir, file, env } = fixture(t);
  writeFileSync(file, 'before\n');
  const preload = join(dir, 'startup-gap.cjs');
  writeFileSync(preload, `const fs = require('node:fs'), watch = fs.watch, stat = fs.fstatSync;
Object.defineProperty(process, 'platform', { value: 'darwin' });
fs.watchFile = () => { throw Error('unexpected polling'); };
fs.watch = function(path, ...args) {
  // Suppress directory events to model the asynchronous FSEvents registration
  // gap, while keeping the file's real native watcher and actual I/O.
  if (fs.statSync(path).isDirectory()) args[args.length - 1] = () => {};
  return watch.call(this, path, ...args);
};
let count = 0;
fs.fstatSync = function(...args) {
  const result = stat.apply(this, args);
  if (++count === 2) process.stderr.write('READY\\n');
  return result;
};`);
  const child = spawn('node', ['--require', preload, script, '--follow'], { env });
  const exit = once(child, 'exit');
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const wait = async predicate => {
    const end = Date.now() + 2500;
    while (!predicate()) {
      if (Date.now() > end) throw Error(JSON.stringify({ stdout, stderr }));
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };
  try {
    await wait(() => stdout === 'before\n' && stderr.includes('READY'));
    appendFileSync(file, 'during gap\n');
    await wait(() => stdout.includes('during gap\n'));
    assert.equal(stdout, 'before\nduring gap\n');
  } finally { child.kill(); await exit; }
});

for (const platform of ['win32', 'darwin']) {
  test(`${platform} stable parent subscription catches first write after directory recreation`, async t => {
    const { dir, file, env } = fixture(t);
    writeFileSync(file, 'before\n');
    const preload = join(dir, 'parent-recreation.cjs');
    writeFileSync(preload, `const fs = require('node:fs'), path = require('node:path');
const watch = fs.watch, fstat = fs.fstatSync, stat = fs.statSync;
let replacing = false, childActive = false;
fs.statSync = function(target, ...args) {
  if (process.platform === 'win32' && replacing && childActive && target === path.dirname(process.env.OWNED_LOG)) {
    throw Object.assign(Error('delete pending'), {code:'EPERM'});
  }
  return stat.call(this, target, ...args);
};
Object.defineProperty(process, 'platform', { value: process.env.TEST_PLATFORM });
fs.watchFile = () => { throw Error('unexpected polling'); };
let count = 0;
fs.fstatSync = function(...args) {
  const result = fstat.apply(this, args);
  if (++count === 2) process.stderr.write('READY\\n');
  return result;
};
fs.watch = function(target, options, callback) {
  if (typeof options === 'function') { callback = options; options = {}; }
  const isRoot = target === process.env.CLAUDE_MEM_DATA_DIR;
  const isLogs = target === path.dirname(process.env.OWNED_LOG);
  // Model Windows delete-pending child handles, and macOS child FSEvents
  // activation gaps. The stable parent emits nested file events only when
  // subscribed recursively. All log reads and file writes remain real.
  if (isLogs && process.platform === 'win32') {
    const watcher = watch(target, options, () => {});
    childActive = true;
    watcher.once('close', () => { childActive = false; });
    return watcher;
  }
  if (isLogs) return watch(target, options, () => {});
  if (isRoot) {
    const watcher = watch(target, (event, name) => {
      if (String(name) === 'logs' && !replacing && fs.existsSync(path.dirname(process.env.OWNED_LOG))) {
        replacing = true;
        callback(event, name);
        process.stderr.write('ROOT_RECREATED\\n');
      }
    });
    // A deterministic signal models delivery by the already-active native
    // recursive parent subscription, with no event from a newly armed child.
    process.on('SIGUSR2', () => {
      if (options.recursive) callback('rename', path.join('logs', path.basename(process.env.OWNED_LOG)));
    });
    return watcher;
  }
  return watch(target, options, callback);
};`);
    // SIGUSR2 is used only by the Linux model; native replacement is covered
    // by the separate real directory test on all platforms.
    if (process.platform !== 'linux') return t.skip('Linux platform-event model');
    const child = spawn('node', ['--require', preload, script, '--follow'], {
      env: { ...env, TEST_PLATFORM: platform, OWNED_LOG: file },
    });
    const exit = once(child, 'exit');
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const wait = async predicate => {
      const end = Date.now() + 2500;
      while (!predicate()) {
        if (Date.now() > end) throw Error(JSON.stringify({ stdout, stderr }));
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    };
    try {
      await wait(() => stdout === 'before\n' && stderr.includes('READY'));
      renameSync(join(dir, 'logs'), join(dir, 'old-logs'));
      mkdirSync(join(dir, 'logs'));
      // Deliver the parent directory event with no new log file yet.
      // Use a separate acknowledgement from the modeled root callback below.
      await wait(() => stderr.includes('ROOT_RECREATED'));
      writeFileSync(file, 'first replacement\n');
      child.kill('SIGUSR2');
      await wait(() => stdout.includes('first replacement\n'));
      assert.equal(stdout, 'before\nfirst replacement\n');
    } finally { child.kill(); await exit; }
  });
}
