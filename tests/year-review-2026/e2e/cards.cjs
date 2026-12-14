// Optional browser lane for the synthetic reports retained by installed.py.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');

const forbidden = /CANARY-|fixture\.invalid|fictional observatory|11454817-4321-4972-b3dd-1f2ab0b6cc11/i;
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const file = (dir, name) => pathToFileURL(join(dir, name + '.html')).href;

async function instruments(context) {
  await context.addInitScript(() => {
    // Openerless links can initialize a fresh window twice in Chromium.
    if (window.drawn instanceof Set) return;
    window.drawn = new Set();
    const { fillText } = CanvasRenderingContext2D.prototype;
    CanvasRenderingContext2D.prototype.fillText = function (...args) {
      window.drawn.add(String(args[0]));
      return fillText.apply(this, args);
    };
    window.copies = [];
    window.shares = [];
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        async writeText(value) {
          if (window.denyCopy) throw Error('Clipboard unavailable');
          window.copies.push(value);
        },
      },
    });
    Object.defineProperty(navigator, 'canShare', { value: (x) => x.files?.length === 1 });
    Object.defineProperty(navigator, 'share', {
      value: async (item) => {
        if (window.shareError) throw new DOMException('Share failed', window.shareError);
        const f = item.files[0];
        const digest = await crypto.subtle.digest('SHA-256', await f.arrayBuffer());
        const sha = [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, '0')).join('');
        window.shares.push({ fields: Object.keys(item), name: f.name, type: f.type, count: item.files.length, sha });
      },
    });
  });
}

async function layout(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const errors = await page.evaluate(() => {
    const scope = document.querySelector('dialog[open]') || document.documentElement;
    const hidden = [...scope.querySelectorAll('button,a,code')].filter((el) => {
      const { x, right, width } = el.getBoundingClientRect();
      return width > 0 && (x < -1 || right > innerWidth + 1);
    });
    return { overflow: scope.scrollWidth > scope.clientWidth + 1, cut: hidden.map((el) => el.innerText) };
  });
  assert.deepEqual(errors, { overflow: false, cut: [] });
}

async function exportsFor(page, dest, save = false) {
  const files = {};
  await page.click('[data-action=export]');
  await page.waitForSelector('#details[data-panel=export]');
  for (const card of ['identity', 'run', 'year']) {
    await page.click('[data-card=' + card + ']');
    for (const format of ['portrait', 'story']) {
      await page.click('[data-format=' + format + ']');
      assert.equal(await page.locator('[data-card][aria-pressed=true]').getAttribute('data-card'), card);
      assert.equal(await page.locator('[data-format][aria-pressed=true]').getAttribute('data-format'), format);
      const name = 'Claude-Mem-2026-' + card + '-' + format + '.png';
      const link = page.locator('#image-preview a[download="' + name + '"]');
      const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
      assert.equal(download.suggestedFilename(), name);
      const bytes = readFileSync(await download.path());
      assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.equal(bytes.readUInt32BE(16), 1080);
      assert.equal(bytes.readUInt32BE(20), format === 'story' ? 1920 : 1350);
      const url = await link.getAttribute('href');
      const exactPreview = await link.evaluate(
        (anchor) => anchor.href === document.querySelector('#image-preview canvas').toDataURL('image/png'),
      );
      assert(exactPreview);
      assert.equal(hash(Buffer.from(url.split(',')[1], 'base64')), hash(bytes));
      files[name] = hash(bytes);
      if (save) {
        writeFileSync(join(dest, name), bytes, { mode: 0o600 });
        const before = await page.evaluate(() => window.shares.length);
        await page.click('[data-action=share]');
        await page.waitForFunction((n) => window.shares.length > n, before);
        assert.deepEqual(await page.evaluate(() => window.shares.at(-1)), {
          fields: ['files'],
          name,
          type: 'image/png',
          count: 1,
          sha: files[name],
        });
      }
      await download.delete();
    }
  }
  if (save) {
    await page.evaluate(() => (window.shareError = 'AbortError'));
    await page.click('[data-action=share]');
    assert.equal(await page.locator('#image-preview [role=status]').innerText(), '');
    await page.evaluate(() => (window.shareError = 'NotAllowedError'));
    await page.click('[data-action=share]');
    assert.match(await page.locator('#image-preview [role=status]').innerText(), /Save PNG/);
    await page.evaluate(() => (window.shareError = ''));
  }
  await page.keyboard.press('Escape');
  await page.locator('#details').waitFor({ state: 'hidden' });
  assert.equal(new Set(Object.values(files)).size, 6);
  const labels = await page.evaluate(() => [...window.drawn].join('\n'));
  assert.doesNotMatch(labels, forbidden);
  assert.doesNotMatch(labels, /Cloud Sync|30 days free|trial|account details/i);
  return files;
}

// Compare the same points in the two films. The ordinary playback test below
// runs on Chromium's own clock, including pause, skip and automatic ending.
async function filmLabels(context, dir) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.addInitScript(() => {
    let next = 0;
    const callbacks = new Map();
    window.requestAnimationFrame = (callback) => {
      callbacks.set(++next, callback);
      return next;
    };
    window.cancelAnimationFrame = (id) => callbacks.delete(id);
    window.stepFrame = (now) => {
      const frame = [...callbacks.values()];
      callbacks.clear();
      for (const fn of frame) fn(now);
    };
  });
  const snapshot = async (name) => {
    await page.goto(file(dir, name));
    await page.waitForFunction(() => !document.getElementById('player').hidden, undefined, { polling: 30 });
    const labels = await page.evaluate(() => {
      const film = document.getElementById('film');
      const text = [film.getAttribute('aria-label')];
      for (let ms = 0; ms <= 18_000; ms += 250) {
        window.drawn.clear();
        window.stepFrame(ms);
        text.push([...window.drawn].join('|'));
      }
      if (!document.getElementById('player').hidden) throw Error('Incomplete film');
      return text;
    });
    assert(labels[0] && labels.slice(1).some(Boolean));
    assert.doesNotMatch(labels.join('\n'), forbidden);
    return labels;
  };
  try {
    assert.deepEqual(await snapshot('titles'), await snapshot('free'));
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

async function run(dir) {
  const { chromium } = require(process.env.PW || 'playwright');
  const browser = await chromium.launch({ headless: true, args: ['--disable-background-networking'] });
  const screens = join(dir, 'screens');
  mkdirSync(screens, { recursive: true, mode: 0o700 });
  const issues = [];
  try {
    const context = await browser.newContext({
      offline: true,
      serviceWorkers: 'block',
      acceptDownloads: true,
      reducedMotion: 'reduce',
      viewport: { width: 1440, height: 900 },
    });
    context.setDefaultTimeout(8000);
    await instruments(context);
    await context.route(/^https?:/, (route) => {
      issues.push(route.request().url());
      return route.abort();
    });
    const page = await context.newPage();
    page.on('pageerror', (err) => issues.push(err.message));
    let reference;
    for (const name of ['free', 'titles', 'trial', 'waiting', 'connected', 'replica']) {
      await page.goto(file(dir, name));
      await page.waitForSelector('#stage h1');
      assert.equal(await page.locator('#player').isVisible(), false);
      const text = await page.locator('#stage').innerText();
      assert.doesNotMatch(text, forbidden);
      if (name === 'replica') {
        assert.equal(await page.locator('[data-action=cloud],[data-action=export]').count(), 0);
        await page.screenshot({ path: join(screens, 'received-only.png'), fullPage: true });
        continue;
      }
      if (name === 'titles' || name === 'free') {
        const offer = await page.locator('.carry').innerText();
        assert.match(await page.locator('.carry .example').innerText(), /Laptop[\s\S]*Desktop/i);
        assert.match(offer, /on your other computer/i);
        assert.doesNotMatch(offer, /phone|browser/i);
        await page.click('#info');
        await page.locator('summary').filter({ hasText: 'First and last memories' }).click();
        const detail = await page.locator('#moments').innerText();
        if (name === 'titles') {
          assert.match(detail, /CANARY-title-0/);
          assert.match(detail, /Use plum for the fictional observatory/);
          assert.doesNotMatch(detail, /CANARY-prompt|CANARY-narrative|CANARY-project/);
          await page.locator('#details').screenshot({ path: join(screens, 'private-titles.png') });
        } else assert.doesNotMatch(detail, forbidden);
        await page.keyboard.press('Escape');
        await page.locator('#details').waitFor({ state: 'hidden' });
        assert.doesNotMatch(await page.locator('body').innerText(), forbidden);
      }
      if (name !== 'connected') {
        const link = page.locator('[data-action=cloud][data-cloud=handoff]');
        assert.equal(
          await link.getAttribute('href'),
          'https://cmem.ai/cloud-sync/start?offer=cloud_sync_monthly&trial_entry=skills&utm_source=claude_mem_skill&utm_campaign=year_in_review_2026',
        );
        assert.equal(await link.getAttribute('referrerpolicy'), 'no-referrer');
        assert.equal(await link.getAttribute('rel'), 'noopener noreferrer');
      }
      const files = await exportsFor(page, screens, !reference);
      reference ??= files;
      assert.deepEqual(files, reference);
      for (const [width, height] of [
        [1440, 900],
        [390, 844],
        [320, 568],
        [844, 390],
      ]) {
        await page.setViewportSize({ width, height });
        await page.evaluate(() => window.scrollTo(0, 0));
        await layout(page);
        if (width === 1440 || width === 390)
          await page.screenshot({ path: join(screens, name + '-' + width + '.png'), fullPage: true });
        await page.click('[data-action=export]');
        await layout(page);
        await page.keyboard.press('Escape');
        if (name === 'connected') {
          await page.click('[data-action=cloud]');
          await layout(page);
          assert.match(await page.locator('#details').innerText(), /open the synced observation[\s\S]*Add to Trial in Review/);
          assert.equal(await page.locator('[data-cloud=account]').getAttribute('referrerpolicy'), 'no-referrer');
          assert.equal(await page.locator('[data-cloud=connect]').getAttribute('href'), 'https://cmem.ai/account');
          await page.evaluate(() => (window.denyCopy = true));
          await page.click('[data-cloud=copy]');
          assert.match(await page.locator('#copy-status').innerText(), /manual/i);
          await page.evaluate(() => (window.denyCopy = false));
          await page.click('[data-cloud=copy]');
          assert.equal(await page.evaluate(() => window.copies.at(-1)), 'npx claude-mem install');
          await page.click('[data-cloud=back]');
        }
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      if (name === 'free') {
        await page.click('[data-cloud=decline]');
        assert.equal(await page.locator('[data-action=cloud]').count(), 0);
        assert.deepEqual(await exportsFor(page, screens), reference);
      }
      console.log('PASS', name, '• identical six PNGs, responsive actions, no private text');
    }
    writeFileSync(join(dir, 'card-hashes.json'), JSON.stringify(reference, null, 2) + '\n', { mode: 0o600 });
    await filmLabels(context, dir);
    console.log('PASS saved titles visible in private details only, identical film labels and six exports');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(file(dir, 'free'));
    await page.waitForSelector('#player');
    await page.waitForFunction(() => document.querySelector('#progress').value > 0.5);
    await page.click('#pause');
    const at = await page.locator('#progress').evaluate((el) => el.value);
    await layout(page);
    assert.equal(await page.locator('#progress').evaluate((el) => el.value), at);
    await page.click('#pause');
    await page.waitForFunction((t) => document.querySelector('#progress').value > t, at);
    await page.click('#skip');
    await page.click('[data-action=replay]');
    await page.waitForSelector('#player');
    await page.waitForSelector('#stage h1', { timeout: 26000 });
    assert.equal(await page.locator('#stage h1').count(), 1);
    assert.equal(await page.locator('#player').isVisible(), false);
    assert.doesNotMatch(await page.evaluate(() => [...window.drawn].join('\n')), forbidden);
    assert.deepEqual(issues, []);
    console.log(
      'PASS zero-click playback, pause, skip, replay, automatic ending, local share, zero network requests',
    );
  } finally {
    await browser.close();
  }
}

module.exports = { exportsFor, instruments, layout, file };
if (require.main === module)
  run(resolve(process.argv[2])).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
