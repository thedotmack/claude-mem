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
    // A centered grid can still strand the only action in its first column.
    if (scope === document.documentElement && matchMedia('(max-width: 760px)').matches) {
      const buttons = [...document.querySelectorAll('.recap-actions .action')].map(el => el.getBoundingClientRect());
      if (buttons.length) {
        const story = document.getElementById('story').getBoundingClientRect();
        const left = Math.min(...buttons.map(b => b.left));
        const right = Math.max(...buttons.map(b => b.right));
        const offset = (left + right - story.left - story.right) / 2;
        if (Math.abs(offset) > 1) throw Error(`Recap actions are ${offset}px off center at ${innerWidth}px`);
      }
    }
    return { overflow: scope.scrollWidth > scope.clientWidth + 1, cut: hidden.map((el) => el.innerText) };
  });
  assert.deepEqual(errors, { overflow: false, cut: [] });
}

async function featuredFor(page) {
  const entry = page.locator('[data-action=export]');
  assert.equal(await entry.innerText(), 'Share My Card');
  assert.equal(await page.locator('[data-action=replay]').count(), 0);
  await entry.click();
  const button = page.locator('[data-action=share]');
  assert.equal(await button.innerText(), 'Share image');
  const before = await page.evaluate(() => window.shares.length);
  await button.click();
  await page.waitForFunction((n) => window.shares.length === n + 1, before);
  assert.equal(await page.locator('dialog[open]').count(), 1);
  await page.keyboard.press('Escape');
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
    if (card === 'identity') assert.match(caption, /^I’m The .+\. 240 memories in 2026\. What did you build\?/);
    if (card === 'run') assert.match(caption, /streak was 60 days/);
    if (card === 'year') assert.match(caption, /240 memories/);
    await page.evaluate(() => { window.open = (...args) => { window.draft = args; }; });
    await page.getByRole('button', { name: 'Draft on X ↗' }).click();
    const [url, target, features] = await page.evaluate(() => window.draft);
    assert.equal(url, 'https://x.com/intent/tweet?text=' + encodeURIComponent(caption));
    assert.equal(target, '_blank');
    assert.equal(features, 'noopener,noreferrer');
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
    const link = p.locator('#image-preview a[download]');
    assert.equal(await link.innerText(), 'Save PNG');
    const [download] = await Promise.all([p.waitForEvent('download'), link.click()]);
    assert.equal(download.suggestedFilename(), name);
    assert.equal(hash(readFileSync(await download.path())), reference[name]);
    await download.delete();
  };
  await page.goto(file(dir, 'free'));
  await page.click('[data-action=export]');
  const downloads = [];
  page.on('download', (d) => downloads.push(d));
  await page.evaluate(() => (window.shareError = 'AbortError'));
  await page.click('[data-action=share]');
  assert.equal(await page.locator('#share-note').innerText(), '');
  assert.equal(await page.locator('[data-action=share]').innerText(), 'Share image');
  await page.evaluate(() => (window.shareError = 'NotAllowedError'));
  await page.click('[data-action=share]');
  assert.match(await page.locator('#share-note').innerText(), /Sharing is unavailable/);
  assert.equal(downloads.length, 0);
  assert.equal(await page.locator('#image-preview a.primary').count(), 1);
  await save(page);
  assert.equal(downloads.length, 1);
  await page.reload();
  assert.equal(await featuredFor(page), reference[name], 'the standard card survives a reload');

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
    await p.click('[data-action=export]');
    if (mode === 'copy') {
      assert.equal(await p.locator('[data-action=share]').innerText(), 'Copy my card');
      await p.click('[data-action=share]');
      await p.waitForFunction(() => !!window.copied);
      assert.deepEqual(await p.evaluate(() => window.copied), { count: 1, types: ['image/png'], sha: reference[name] });
      assert.match(await p.locator('#share-note').innerText(), /Card copied/);
      await p.evaluate(() => (window.denyCopy = true));
      await p.click('[data-action=share]');
      assert.match(await p.locator('#share-note').innerText(), /Copying is unavailable/);
    }
    await save(p);
    await p.close();
  }
  await fallback.close();
  console.log('PASS card picker PNG, cancel, permission denial, reload, clipboard and download fallback');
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

// Use the actual offline script with a recording fetch stub. No page may
// contact checkout, an analytics service or even an actual local listener.
async function visibility(context, popup, empty) {
  async function preview({ html = popup, reduced = true, expired = false, dnt = false, noObserver = false } = {}) {
    const page = await context.newPage();
    if (!reduced) await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(({ dnt, noObserver }) => {
      window.actions = [];
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      if (dnt) Object.defineProperty(navigator, 'doNotTrack', { value: '1' });
      if (noObserver) window.IntersectionObserver = undefined;
      window.fetch = async url => { window.actions.push(url.split('/').pop()); };
    }, { dnt, noObserver });
    const until = Date.now() + (expired ? -1 : 60000);
    await page.setContent(html.replace('</head>',
      '<meta name="local-actions" content="http://127.0.0.1:1/local" data-until="' + until + '"></head>'));
    await page.evaluate(() => {
      document.addEventListener('click', event => { if (event.target.closest('a')) event.preventDefault(); }, true);
    });
    await page.waitForSelector(reduced ? '#stage h1' : '#player');
    return page;
  }
  const visible = (page, show) => page.evaluate(show => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: !show });
    document.dispatchEvent(new Event('visibilitychange'));
  }, show);
  const waitFor = (page, name) => page.waitForFunction(name => window.actions.includes(name), name);
  const check = async (page, expected) => {
    await page.evaluate(() => new Promise(done =>
      requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)))));
    assert.deepEqual(await page.evaluate(() => window.actions.slice().sort()), expected.slice().sort());
  };
  const seen = ['recap_opened', 'cards_seen', 'cloud_cta_seen', 'trial_offer_seen'];
  const page = await preview();
  await check(page, []);
  await page.evaluate(() => {
    delete document.hidden;
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await check(page, []);
  await page.evaluate(() => {
    delete document.visibilityState;
    document.querySelector('#deck canvas').style.transform = 'translateX(-200vw)';
    // Leave just 35% of the button inside the viewport.
    Object.assign(document.querySelector('[data-cloud=handoff]').style,
      { position: 'fixed', left: '100px', top: '100vh', transform: 'translateY(-35%)' });
  });
  await visible(page, true);
  await waitFor(page, 'recap_opened');
  await check(page, ['recap_opened']);
  await page.locator('#deck canvas').first().evaluate(el => el.style.removeProperty('transform'));
  await waitFor(page, 'cards_seen');
  await page.click('[data-action=export]');
  await page.locator('[data-cloud=handoff]').evaluate(el => el.removeAttribute('style'));
  await page.setViewportSize({ width: 1280, height: 800 });
  await check(page, ['recap_opened', 'cards_seen', 'picker_opened']);
  await page.keyboard.press('Escape');
  await waitFor(page, 'trial_offer_seen');
  await visible(page, false);
  await visible(page, true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('[data-cloud=handoff]').click();
  await page.locator('[data-cloud=handoff]').click();
  await check(page, [...seen, 'picker_opened', 'cloud_clicked', 'trial_offer_clicked']);
  await page.close();

  const cancelled = await preview();
  await cancelled.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
    document.querySelector('[data-cloud=decline]').click();
  });
  await waitFor(cancelled, 'cards_seen');
  await check(cancelled, ['cards_seen', 'recap_opened']);
  await cancelled.close();

  const sample = popup.replace(/(<script id="data" type="application\/octet-stream">)([^<]+)/, (_, tag, encoded) => {
    const model = JSON.parse(Buffer.from(encoded, 'base64').toString());
    return tag + Buffer.from(JSON.stringify({ ...model, sample: true })).toString('base64');
  });
  for (const settings of [{ html: empty }, { html: sample }, { expired: true }, { dnt: true }, { noObserver: true }]) {
    const silent = await preview(settings);
    await visible(silent, true);
    await check(silent, []);
    await silent.close();
  }
  for (const mode of ['skip', 'reduced-motion', 'finish']) {
    const film = await preview({ reduced: false });
    await check(film, []);
    await visible(film, true);
    await waitFor(film, 'recap_opened');
    await check(film, ['recap_opened']);
    if (mode === 'skip') await film.click('#skip');
    if (mode === 'reduced-motion') {
      await visible(film, false);
      await film.emulateMedia({ reducedMotion: 'reduce' });
      await film.waitForSelector('#stage h1');
      await check(film, ['recap_opened']);
      await visible(film, true);
    }
    if (mode === 'finish') await film.waitForSelector('#stage h1', { timeout: 26000 });
    await waitFor(film, 'cards_seen');
    await waitFor(film, 'trial_offer_seen');
    await check(film, mode === 'finish' ? [...seen, 'film_finished'] : seen);
    await film.close();
  }
  console.log('PASS hidden, offscreen, reflow, modal, decline, empty, expiry, DNT, skips and complete playback');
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
    // Use the packaged free report with the same flag the panel renderer
    // writes. Exercise the shipped JS and the actual link without opening it.
    const post = 'https://x.com/Claude_Memory/status/123456789';
    const popup = readFileSync(join(dir, 'free.html'), 'utf8').replace(
      /(<script id="data" type="application\/octet-stream">)([^<]+)/,
      (_, tag, encoded) => {
        const model = JSON.parse(Buffer.from(encoded, 'base64').toString());
        assert.equal(model.fromPanel, undefined);
        return tag + Buffer.from(JSON.stringify({ ...model, fromPanel: true, post, postExpiry: Date.now() + 60000 })).toString('base64');
      },
    );
    await page.setContent(popup);
    assert.equal(
      await page.locator('[data-action=cloud][data-cloud=handoff]').getAttribute('href'),
      'https://cmem.ai/2026/sync/popup',
    );
    const thread = page.locator('.support-post');
    assert.equal(await thread.innerText(), 'Repost on X ↗');
    assert.equal(await thread.getAttribute('href'), post);
    assert.equal(await thread.getAttribute('rel'), 'noopener noreferrer');
    assert.match(await page.locator('.repost-note').innerText(), /open source/);
    assert.equal(await page.locator('.recap-actions .secondary').count(), 2);
    await layout(page);
    await page.screenshot({ path: join(screens, 'popup-offer.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await layout(page);
    assert.equal(await thread.isVisible(), true);
    await page.setViewportSize({ width: 1440, height: 900 });
    await visibility(context, popup, readFileSync(join(dir, 'replica.html'), 'utf8'));
    console.log('PASS popup recap links to the attributed no-card trial');
    let reference;
    for (const name of ['free', 'titles', 'trial', 'waiting', 'connected', 'replica']) {
      await page.goto(file(dir, name));
      await page.waitForSelector('#stage h1');
      assert.equal(await page.locator('#player').isVisible(), false);
      const text = await page.locator('#stage').innerText();
      assert.doesNotMatch(text, forbidden);
      assert.equal(await page.locator('#info,[data-action=counts],#agents,#temp,#tool-mix,#moments').count(), 0);
      assert.doesNotMatch(text, /what counted|include agent tags|include temporary folders/i);
      if (name === 'replica') {
        assert.equal(await page.locator('[data-action=cloud],[data-action=export]').count(), 0);
        await page.screenshot({ path: join(screens, 'received-only.png'), fullPage: true });
        // Exercise both sides of year-end regardless of when the fixture was generated.
        const report = readFileSync(join(dir, 'replica.html'), 'utf8');
        const encoded = await page.locator('#data').textContent();
        const model = JSON.parse(Buffer.from(encoded, 'base64').toString());
        for (const closed of [false, true]) {
          const narrow = await context.newPage();
          await narrow.setViewportSize({ width: 320, height: 568 });
          await narrow.setContent(report.replace(encoded, Buffer.from(JSON.stringify({ ...model, closed })).toString('base64')));
          const hint = narrow.locator('#story p');
          if (closed) assert.equal(await hint.innerText(), 'Check that you’re using the profile you worked in during 2026.');
          else assert.match(await hint.innerText(), /profile where you worked.*saving new memories.*run your recap again/);
          assert.equal(await narrow.locator('[data-action=cloud],[data-action=export],.support-post').count(), 0);
          await layout(narrow);
          const box = await hint.boundingBox();
          assert(box && box.x >= 0 && box.x + box.width <= 320 && box.y >= 0 && box.y + box.height <= 568);
          await narrow.close();
        }
        continue;
      }
      if (name === 'titles' || name === 'free') {
        assert.equal(await page.locator('#offer-title').textContent(), 'Bring your memory everywhere.');
        assert.match(text, /Make a decision in Codex\. Pick up in Grok Build/);
        assert.match(await page.locator('.score').innerText(), /240 memories/);
        assert.doesNotMatch(text, /across computers/i);
        assert.match(text, /Start my free 30-day trial/);
        assert.match(text, /No credit card required\. No automatic charges\./);
        assert.match(text, /\$12\/month if you opt in/);
        assert.match(text, /Already on a trial/);
        assert.equal(await page.locator('#story .primary').getAttribute('data-action'), 'cloud');
        assert.equal(await page.locator('[data-action=export].secondary').count(), 1);
        await page.focus('#scene');
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => document.activeElement.dataset.action), 'cloud');
        assert.doesNotMatch(await page.locator('body').innerText(), forbidden);
      }
      assert.doesNotMatch(text, /another computer|Trial in Review|phone|Laptop.*Desktop/i);
      assert.match(text, /144 of 240 sessions came from Codex\./);
      if (name === 'trial') assert.match(text, /Codex and Grok Build/);
      else if (name === 'free' || name === 'titles') assert.equal(await page.locator('.sync-context').count(), 1);
      else assert.equal(await page.locator('.sync-context').count(), 0);
      assert.equal(await page.locator('.carry a').count(), 1);
      if (name === 'connected') assert.match(text, /This computer has synced a memory/);
      if (name === 'trial') assert.match(text, /Connect another agent/);
      if (name === 'waiting') assert.match(text, /Sign in to check your plan and device sync status/);
      if (name === 'trial' || name === 'connected' || name === 'waiting') {
        assert.doesNotMatch(text, /Start my free 30-day trial|No automatic charges|Bring your memory everywhere/);
        assert.equal(await page.locator('[data-action=export].primary').count(), 1);
      }
      const link = page.locator('[data-action=cloud][data-cloud=handoff]');
      const destination = name === 'trial' ? 'https://cmem.ai/connect'
        : name === 'connected' || name === 'waiting' ? 'https://cmem.ai/account'
        : 'https://cmem.ai/2026/sync';
      assert.equal(await link.getAttribute('href'), destination);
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
            const share = await page.locator('[data-action=export]').boundingBox();
            assert(trial.y + trial.height < share.y && trial.width > share.width);
          }
          for (const action of ['export', 'cloud']) {
            const bounds = await page.locator('[data-action=' + action + ']').boundingBox();
            assert(bounds.y > 0 && bounds.y + bounds.height <= height);
          }
        }
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      if (name === 'free') {
        await page.click('[data-cloud=decline]');
        assert.equal(await page.evaluate(() => document.activeElement?.dataset?.action), 'export');
        assert.equal(await page.locator('[data-action=cloud]').count(), 0);
        assert.match(await page.locator('.score').innerText(), /240 memories/);
        assert.equal(await page.locator('#story .primary').getAttribute('data-action'), 'export');
        assert.deepEqual(await exportsFor(page, screens), reference);
      }
      console.log('PASS', name, '• identical six PNGs, responsive actions, no private text');
    }
    writeFileSync(join(dir, 'card-hashes.json'), JSON.stringify(reference, null, 2) + '\n', { mode: 0o600 });
    await shareFallbacks(browser, page, dir, reference, issues);
    await filmLabels(context, dir);
    console.log('PASS no counting controls or saved titles in the recap, identical film labels and six exports');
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
    await page.waitForSelector('#stage h1');
    assert.equal(await page.locator('[data-action=replay]').count(), 0);
    await page.reload();
    await page.waitForSelector('#player');
    await page.waitForSelector('#stage h1', { timeout: 26000 });
    assert.equal(await page.locator('#stage h1').count(), 1);
    assert.equal(await page.locator('#player').isVisible(), false);
    assert.doesNotMatch(await page.evaluate(() => [...window.drawn].join('\n')), forbidden);
    assert.deepEqual(issues, []);
    console.log(
      'PASS zero-click playback, pause, skip, reload, automatic ending, local share, zero network requests',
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
