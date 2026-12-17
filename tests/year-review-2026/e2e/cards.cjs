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
    window.cardLabels = new Set();
    const { fillText } = CanvasRenderingContext2D.prototype;
    CanvasRenderingContext2D.prototype.fillText = function (...args) {
      window.drawn.add(String(args[0]));
      // The private film can name tools. Neither the deck nor any rendered
      // export may use them, including canvases drawn before DOM insertion.
      if (this.canvas.id !== 'film') window.cardLabels.add(String(args[0]));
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
        if (!navigator.userActivation.isActive) throw Error('Lost the click');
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

async function featuredFor(page) {
  const button = page.locator('[data-action=featured]');
  assert.equal(await button.innerText(), 'Share my card');
  const before = await page.evaluate(() => window.shares.length);
  await button.click();
  await page.waitForFunction((n) => window.shares.length === n + 1, before);
  assert.equal(await page.locator('dialog[open]').count(), 0);
  const png = await page.locator('#deck canvas').first().evaluate((c) => c.toDataURL().split(',')[1]);
  const sha = hash(Buffer.from(png, 'base64'));
  assert.deepEqual(await page.evaluate(() => window.shares.at(-1)), {
    fields: ['files'], name: 'Claude-Mem-2026-identity-portrait.png', type: 'image/png', count: 1, sha,
  });
  return sha;
}

async function exportsFor(page, dest, save = false) {
  const files = {};
  const featured = await featuredFor(page);
  await page.click('[data-action=export]');
  await page.waitForSelector('#details[data-panel=export]');
  const captions = new Set();
  for (const card of ['identity', 'run', 'year']) {
    await page.click('[data-card=' + card + ']');
    const caption = await page.locator('#card-caption').textContent();
    assert.match(caption, /\?\nhttps:\/\/cmem\.ai\/2026$/);
    assert.doesNotMatch(caption, forbidden);
    assert.doesNotMatch(caption, /Cloud Sync|trial|Codex|Grok Build|file:\/\/|\?r=/i);
    if (card === 'identity') assert.match(caption, /^I’m The .+\. What are you\?/);
    if (card === 'run') assert.match(caption, /streak was 60 days/);
    if (card === 'year') assert.match(caption, /240 memories/);
    captions.add(caption);
    await page.click('#suggested-caption button');
    assert.equal(await page.evaluate(() => window.copies.at(-1)), caption);
    for (const format of ['portrait', 'story']) {
      await page.click('[data-format=' + format + ']');
      assert.equal(await page.locator('#card-caption').textContent(), caption);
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
  assert.equal(captions.size, 3);
  if (save) {
    await page.evaluate(() => (window.denyCopy = true));
    await page.click('#suggested-caption button');
    assert.equal(await page.evaluate(() => window.getSelection().toString()), await page.locator('#card-caption').textContent());
    await page.evaluate(() => (window.denyCopy = false));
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
  assert.equal(featured, files['Claude-Mem-2026-identity-portrait.png']);
  assert.doesNotMatch(await page.evaluate(() => [...window.drawn].join('\n')), forbidden);
  const labels = await page.evaluate(() => [...window.cardLabels].join('\n'));
  assert.match(labels, /memories/);
  assert.doesNotMatch(labels, /Cloud Sync|30 days free|trial|account details|Codex|Grok Build/i);
  return files;
}

async function shareFallbacks(browser, page, dir, reference, issues) {
  const name = 'Claude-Mem-2026-identity-portrait.png';
  const save = async (p) => {
    const link = p.locator('[data-action=featured]');
    assert.equal(await link.innerText(), 'Save my card');
    const [download] = await Promise.all([p.waitForEvent('download'), link.click()]);
    assert.equal(download.suggestedFilename(), name);
    assert.equal(hash(readFileSync(await download.path())), reference[name]);
    await download.delete();
  };
  await page.goto(file(dir, 'free'));
  const downloads = [];
  page.on('download', (d) => downloads.push(d));
  await page.evaluate(() => (window.shareError = 'AbortError'));
  await page.click('[data-action=featured]');
  assert.equal(await page.locator('#share-note').innerText(), '');
  assert.equal(await page.locator('[data-action=featured]').innerText(), 'Share my card');
  await page.evaluate(() => (window.shareError = 'NotAllowedError'));
  await page.click('[data-action=featured]');
  assert.match(await page.locator('#share-note').innerText(), /Sharing is unavailable/);
  assert.equal(downloads.length, 0);
  assert.equal(await page.locator('#featured a.secondary').count(), 1);
  await page.click('[data-cloud=decline]');
  assert.equal(await page.locator('#featured a.primary').count(), 1);
  await save(page);
  assert.equal(downloads.length, 1);
  await page.reload();
  await page.click('#info');
  await page.click('#temp');
  await page.keyboard.press('Escape');
  assert.notEqual(await featuredFor(page), reference[name], 'rebuild the PNG after a scope change');

  const fallback = await browser.newContext({ offline: true, reducedMotion: 'reduce', acceptDownloads: true });
  fallback.setDefaultTimeout(8000);
  await fallback.route(/^https?:/, (route) => {
    issues.push(route.request().url());
    return route.abort();
  });
  for (const mode of ['copy', 'save']) {
    const p = await fallback.newPage();
    p.on('pageerror', (err) => issues.push(err.message));
    await p.addInitScript((mode) => {
      Object.defineProperty(navigator, 'canShare', { value: () => { throw Error('File sharing unavailable'); } });
      Object.defineProperty(navigator, 'share', { value: () => { throw Error('Unexpected share'); } });
      Object.defineProperty(navigator, 'clipboard', { value: mode === 'save' ? undefined : {
        async write(items) {
          if (window.denyCopy) throw Error('Clipboard unavailable');
          const png = await items[0].getType('image/png');
          const bytes = await crypto.subtle.digest('SHA-256', await png.arrayBuffer());
          window.copied = { count: items.length, types: items[0].types,
            sha: [...new Uint8Array(bytes)].map((x) => x.toString(16).padStart(2, '0')).join('') };
        },
      } });
    }, mode);
    await p.goto(file(dir, 'titles'));
    if (mode === 'copy') {
      assert.equal(await p.locator('[data-action=featured]').innerText(), 'Copy my card');
      await p.click('[data-action=featured]');
      await p.waitForFunction(() => !!window.copied);
      assert.deepEqual(await p.evaluate(() => window.copied), { count: 1, types: ['image/png'], sha: reference[name] });
      assert.match(await p.locator('#share-note').innerText(), /Card copied/);
      await p.evaluate(() => (window.denyCopy = true));
      await p.click('[data-action=featured]');
      assert.match(await p.locator('#share-note').innerText(), /Copying is unavailable/);
    }
    await save(p);
    await p.close();
  }
  await fallback.close();
  console.log('PASS one-click PNG, cancel, permission denial, changed filters, clipboard and download fallback');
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
    assert.match(labels[0], /Codex · 144 of 240 sessions/);
    assert(labels.slice(1).some((frame) => frame.includes('Codex · 144 of 240 sessions')));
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
        assert.equal(await page.locator('[data-action=cloud],[data-action=export],[data-action=featured]').count(), 0);
        await page.screenshot({ path: join(screens, 'received-only.png'), fullPage: true });
        continue;
      }
      if (name === 'titles' || name === 'free') {
        assert.match(text, /You’ve built 240 memories\.\s+Take them everywhere\./);
        assert.match(text, /Sync new memories from Codex and Grok Build across computers\./);
        assert.match(text, /Start my free 30-day trial/);
        assert.match(text, /No credit card required\. No automatic charges\./);
        assert.match(text, /\$12\/month if you opt in/);
        assert.match(text, /Already on a trial/);
        assert.equal(await page.locator('#story .primary').getAttribute('data-action'), 'cloud');
        assert.equal(await page.locator('#featured .secondary').count(), 1);
        await page.focus('#info');
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => document.activeElement.dataset.action), 'cloud');
        await page.click('#info');
        await page.locator('#tool-mix summary').click();
        assert.deepEqual(await page.locator('#tool-mix .pair').allTextContents(), [
          'Codex144 sessions · 144 memories',
          'Grok Build96 sessions · 96 memories',
        ]);
        await page.locator('#tool-mix summary').click();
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
      assert.doesNotMatch(text, /another computer|Trial in Review|phone|Laptop.*Desktop/i);
      assert.match(text, /144 of 240 sessions came from Codex\./);
      if (['free', 'titles', 'trial'].includes(name)) assert.match(text, /Codex and Grok Build/);
      else assert.equal(await page.locator('.sync-context').count(), 0);
      assert.equal(await page.locator('.carry a').count(), 1);
      if (name === 'connected') assert.match(text, /This computer has synced a memory/);
      if (name === 'trial') assert.match(text, /Connect this computer/);
      if (name === 'trial' || name === 'connected' || name === 'waiting') {
        assert.doesNotMatch(text, /Start my free 30-day trial|No automatic charges|You’ve built/);
        assert.equal(await page.locator('#featured .primary').count(), 1);
      }
      const link = page.locator('[data-action=cloud][data-cloud=handoff]');
      assert.equal(
        await link.getAttribute('href'),
        'https://cmem.ai/cloud-sync/start?offer=cloud_sync_monthly&trial_entry=skills&utm_source=claude_mem_skill&utm_campaign=year_in_review_2026',
      );
      assert.equal(await link.getAttribute('referrerpolicy'), 'no-referrer');
      assert.equal(await link.getAttribute('rel'), 'noopener noreferrer');
      const files = await exportsFor(page, screens, !reference);
      reference ??= files;
      assert.deepEqual(files, reference);
      for (const [width, height] of [
        [1440, 900],
        [1280, 720],
        [390, 844],
        [320, 568],
        [844, 390],
      ]) {
        await page.setViewportSize({ width, height });
        await page.evaluate(() => {
          document.getElementById('scene').focus({ preventScroll: true });
          window.scrollTo(0, 0);
        });
        await layout(page);
        if (width === 1440 || width === 390)
          await page.screenshot({ path: join(screens, name + '-' + width + '.png'), fullPage: true });
        await page.click('[data-action=export]');
        await layout(page);
        await page.keyboard.press('Escape');
        if (width >= 1024) {
          if (name === 'free') {
            const trial = await page.locator('[data-action=cloud]').boundingBox();
            const share = await page.locator('[data-action=featured]').boundingBox();
            assert(trial.y + trial.height < share.y && trial.width > share.width);
          }
          for (const action of ['featured', 'cloud']) {
            const bounds = await page.locator('[data-action=' + action + ']').boundingBox();
            assert(bounds.y > 0 && bounds.y + bounds.height <= height);
          }
        }
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      if (name === 'free') {
        await page.click('[data-cloud=decline]');
        assert.equal(await page.evaluate(() => document.activeElement?.dataset?.action), 'featured');
        assert.equal(await page.locator('[data-action=cloud]').count(), 0);
        assert.match(await page.locator('.score').innerText(), /240 memories/);
        assert.equal(await page.locator('#story .primary').getAttribute('data-action'), 'featured');
        assert.deepEqual(await exportsFor(page, screens), reference);
      }
      console.log('PASS', name, '• identical six PNGs, responsive actions, no private text');
    }
    writeFileSync(join(dir, 'card-hashes.json'), JSON.stringify(reference, null, 2) + '\n', { mode: 0o600 });
    await shareFallbacks(browser, page, dir, reference, issues);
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

module.exports = { exportsFor, instruments, featuredFor, layout, file };
if (require.main === module)
  run(resolve(process.argv[2])).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
