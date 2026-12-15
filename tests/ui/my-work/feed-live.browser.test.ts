import { expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import express from 'express';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { ViewerRoutes } from '../../../src/services/worker/http/routes/ViewerRoutes.js';
import { WorkViewRoutes } from '../../../src/services/worker/http/routes/WorkViewRoutes.js';
import { HumanCopyWorker } from '../../../src/services/work-view/human-copy-worker.mjs';
import { publishSharedRecords } from '../../../src/services/work-view/shared-record-store.mjs';
import { isSharedProjectionValue } from '../../../src/services/work-view/shared-projection.mjs';
import { workFeedAssetId, workFeedEntryId } from '../../../src/services/work-view/shared-records.mjs';
import type { FeedAsset, FeedEntry } from '../../../src/shared/work-feed.js';
import { REQUEST_BINDING_REASONS } from '../../../src/shared/delivery-inspection.js';
import * as saved from '../../fixtures/work-feed-evidence.js';
import { createGate } from '../../../services/viewer-host/src/gate.js';
import { signToken } from '../../../services/viewer-host/src/token.js';
import {
  chromeExecutablePath, connectToPage, FITS_THE_WINDOW, launchChrome, PAGE_WIDTHS,
  pageFitsTheWindow, REPOSITORY_ROOT, type DevToolsPage, type OwnedChrome,
} from '../../helpers/chrome-devtools.ts';

const requested = Boolean(process.env.CI) || process.env.CLAUDE_MEM_BROWSER_TESTS === '1';
if (requested && !chromeExecutablePath) throw new Error('The installed Feed browser test requires Chromium.');
const browserTest = requested ? it : it.skip;
const owner = 'review-owner';
const device = 'review-laptop';
const project = 'sales';
const scopes = {projectIds: [project], personIds: ['jules'], agentIds: ['codex'], focusIds: ['launch'], instructionIds: []};
const originalAsk = 'Compare the April price tiers before launch.';
const observationTitle = 'Three pricing changes were verified.';
const observed = {kind: 'observation', device, row: '8'} as const;
const ask = {kind: 'prompt', device, row: '7'} as const;
const at = Date.parse('2026-04-17T12:00:00Z');
const base = '/api/work-view/feed/';

function seedEvidence(store: SessionStore) {
  store.db.query(`INSERT INTO sdk_sessions(id,platform_source,content_session_id,memory_session_id,project,
    cwd,user_prompt,started_at,started_at_epoch) VALUES(1,'codex','sales-session','sales-memory',?,'/work/sales',?,'now',1)`).run(project, originalAsk);
  store.db.query(`INSERT INTO user_prompts(id,session_db_id,content_session_id,prompt_number,prompt_text,created_at,created_at_epoch)
    VALUES(7,1,'sales-session',1,?,'now',2)`).run(originalAsk);
  store.db.query(`INSERT INTO observations(id,memory_session_id,project,type,title,prompt_number,created_at,created_at_epoch)
    VALUES(8,'sales-memory',?,'feature',?,1,'now',3)`).run(project, observationTitle);
}

function makeAsset(slot: string, title: string, overrides: Partial<FeedAsset> = {}): FeedAsset {
  return {id: workFeedAssetId(device, 'pricing-event', slot, '1'), originDeviceId: device, sourceEventId: 'pricing-event',
    outputSlot: slot, version: '1', title, assetType: 'spreadsheet', eventAt: at, availability: 'origin-only',
    provenance: [observed], inspectionRefs: [], scopes, ...overrides};
}

async function waitFor(page: DevToolsPage, condition: string) {
  const end = Date.now() + 8000;
  do {
    if (await page.evaluate(condition)) return;
    await Bun.sleep(30);
  } while (Date.now() < end);
  throw new Error('Feed browser condition timed out: ' + condition + '\n' + await page.evaluate('document.body.innerText'));
}

function shows(page: DevToolsPage, selector: string, text: string) {
  return waitFor(page, `[...document.querySelectorAll(${JSON.stringify(selector)})].some(el => el.innerText.includes(${JSON.stringify(text)}))`);
}

async function clickText(page: DevToolsPage, selector: string, text: string) {
  const target = `[...document.querySelectorAll(${JSON.stringify(selector)})].find(el => el.getClientRects().length && el.textContent.trim() === ${JSON.stringify(text)})`;
  await waitFor(page, 'Boolean(' + target + ')');
  await page.evaluate(target + '.click()');
}

// The reference screens keep the decision and connection rows in view. Whole-page
// width alone misses controls clipped by a column or covered by the phone's bars.
async function expectInView(page: DevToolsPage, selectors: string[]) {
  const obscured = await page.evaluate(`(() => {
    const bars = [...document.querySelectorAll('[data-slot="app-bar"], [data-slot="bottom-bar"]')]
      .flatMap(bar => [...bar.getClientRects()]).filter(box => box.width > 0 && box.height > 0);
    return ${JSON.stringify(selectors)}.filter(selector => {
      const element = document.querySelector(selector);
      if (!element) return true;
      const fragments = [...element.getClientRects()].filter(box => box.width > 0 && box.height > 0);
      return !fragments.length || fragments.some(box => {
        if (box.left < 0 || box.top < 0 || box.right > document.documentElement.clientWidth + 1 ||
            box.bottom > innerHeight + 1) return true;
        if (bars.some(bar => bar.left < box.right && bar.right > box.left &&
            bar.top < box.bottom && bar.bottom > box.top)) return true;
        return !element.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
      });
    });
  })()`);
  expect(obscured).toEqual([]);
}

async function capture(page: DevToolsPage, viewport: string, state: string) {
  const directory = process.env.CMEM_FEED_SCREENSHOTS;
  if (!directory) return;
  mkdirSync(directory, {recursive: true});
  await page.evaluate('document.fonts.ready.then(() => true)');
  await page.settle();
  const screenshot = await page.send('Page.captureScreenshot', {format: 'png'});
  writeFileSync(join(directory, `feed-${viewport}-${state}.png`), Buffer.from(screenshot.data, 'base64'));
}

async function checkViewingCopyInvalidation(page: DevToolsPage, store: SessionStore, origin: string, dir: string, reads: string[]) {
  const previousDataDir = process.env.CLAUDE_MEM_DATA_DIR;
  process.env.CLAUDE_MEM_DATA_DIR = dir;
  try {
    const title = 'Saved project image';
    const bucket = join(dir, 'deliverables');
    mkdirSync(bucket);
    const path = join(bucket, 'picture.webp');
    const image = readFileSync(join(REPOSITORY_ROOT, 'src/ui/claude-mem-logomark.webp'));
    writeFileSync(path, image);
    const file = store.db.query(`INSERT INTO deliverables(project,content_session_id,platform_source,title,kind,
      source_path,bucket_path,bytes,sha256,created_at_epoch,occurred_at_epoch,created_at)
      VALUES('work','abc','codex',?,'image','/origin/picture.webp',?,?,?,4,4,'now')`)
      .run(title, path, image.length, createHash('sha256').update(image).digest('hex'));
    await page.send('Page.navigate', {url: origin + '/?view=library'});
    await clickText(page, '.wf-row strong', title);
    await shows(page, '.wf-detail', REQUEST_BINDING_REASONS.missing);
    expect(await page.evaluate("document.querySelector('.wf-findings')")).toBeNull();
    await clickText(page, 'button', 'Open viewing copy');
    await waitFor(page, "document.querySelector('.wf-media img')?.naturalWidth > 0");
    const blobUrl = await page.evaluate("document.querySelector('.wf-media img').src");
    await clickText(page, 'button', 'Show original location');
    await shows(page, 'code', '/origin/picture.webp');
    const assetReads = () => reads.filter(url => url.startsWith(base + 'assets'));
    const before = assetReads().length;
    store.db.query('UPDATE deliverables SET source_path=? WHERE id=?').run('/corrected/picture.webp', file.lastInsertRowid);
    await shows(page, 'button', 'Open viewing copy');
    await shows(page, 'button', 'Show original location');
    expect(await page.evaluate("document.querySelector('.wf-media img')")).toBeNull();
    await waitFor(page, "fetch(" + JSON.stringify(blobUrl) + ").then(() => false, () => true)");
    expect(assetReads()).toHaveLength(before);
    await clickText(page, 'button', 'Show original location');
    await shows(page, 'code', '/corrected/picture.webp');
    await clickText(page, 'button', 'Open viewing copy');
    await waitFor(page, "document.querySelector('.wf-media img')?.naturalWidth > 0");
  } finally {
    if (previousDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
    else process.env.CLAUDE_MEM_DATA_DIR = previousDataDir;
  }
}

browserTest('the installed Feed shows the decision, updates open versions and finds an unmentioned workbook through the hosted viewer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'installed-feed-'));
  const databasePath = join(dir, 'memory.sqlite');
  const store = new SessionStore(databasePath);
  seedEvidence(store);
  const baseline = {
    originDeviceId: device, purpose: 'general' as const, request: ask, evidence: [observed], assetIds: [], scopes,
    authorId: 'codex',
  };
  const decision: FeedEntry = {
    ...baseline,
    id: workFeedEntryId(device, 'approval', 'general'), cause: 'approval',
    headline: 'Price tiers ready for sign-off', body: 'Three price tiers changed in the April release.',
    ownerAction: {approvalBy: 'jules', text: 'Approve the revised enterprise tier.', evidence: [observed]}, createdAt: at,
  };
  const routine: FeedEntry = {...baseline, id: workFeedEntryId(device, 'cleanup', 'general'), cause: 'cleanup',
    headline: 'Archived superseded notes', body: 'The older catalog notes were archived.', createdAt: at + 1000};
  const workbook = makeAsset('rates', 'April pricing workbook', {scopes: {...scopes, personIds: ['jules', 'sam']}});
  const assets = [workbook, makeAsset('notes', 'April pricing notes', {assetType:'document'}),
    makeAsset('other', 'April support workbook', {scopes: {...scopes, agentIds:['support']}}),
    makeAsset('march', 'March pricing workbook', {eventAt: Date.parse('2026-03-20T12:00:00Z')})];
  const putEntry = (value: FeedEntry) => ({kind: 'feed-entry', key: value.id, value});
  const publish = (updates: Array<{kind: string; key: string; value: unknown}>) =>
    publishSharedRecords(store.db, {deviceId: device, project, validateValue: isSharedProjectionValue, updates});
  let upstreamLive = true;
  const signalListeners = new Set<() => void>();
  let providerCalls = 0;
  const humanCopy = new HumanCopyWorker({quietMs: 0, provider: async () => {
    providerCalls++;
    throw new Error('Reading the Feed initiated inference');
  }});
  const routes = new WorkViewRoutes({databasePath, reviewPath: join(dir,'review.json'), setupStatePath: join(dir,'setup.json'),
    ledgerDir: null, humanCopy, autoRefresh: null, focusShares: null, workFeed: {
      db: store.db, principal: () => ({deviceId: device, readerId: owner, workspaceAccount: owner, excludedProjects: ''}),
      sharedWritesEnabled: () => true, notifySeen() {}, isUpstreamLive: () => upstreamLive,
      onUpstreamLiveChange(listener) { signalListeners.add(listener); return () => signalListeners.delete(listener); },
    }});
  const app = express();
  const reads: string[] = [], subscriptions: URLSearchParams[] = [], seen: unknown[] = [], overview: string[] = [];
  const secondaryStreams = {ranked: new Set<express.Response>(), definitions: new Set<express.Response>()};
  const resumed = {ranked: 0, definitions: 0};
  app.use(express.json());
  app.use((req, _res, next) => {
    if (req.path === base + 'events') {
      subscriptions.push(new URL(req.originalUrl, 'http://localhost').searchParams);
      const kind = req.query.order === 'for-you' ? 'ranked' : req.query.collection === 'definitions' ? 'definitions' : null;
      if (kind) {
        if (req.get('Last-Event-ID')) resumed[kind]++;
        secondaryStreams[kind].add(_res);
        _res.once('close', () => secondaryStreams[kind].delete(_res));
      }
    }
    if (req.method === 'GET' && req.path.startsWith(base) && req.path !== base + 'events') reads.push(req.originalUrl);
    if (req.method === 'POST' && req.path === base + 'seen') seen.push(req.body);
    if (['/api/work-view', '/api/work-view/overview', '/api/work-view/events'].includes(req.path)) overview.push(req.path);
    next();
  });
  const bundle = process.env.CMEM_TEST_WORK_VIEW_BUNDLE || join(REPOSITORY_ROOT, 'plugin/ui/work-view');
  new ViewerRoutes(null!, null!, null!, undefined, '', resolve(bundle, '../..')).setupRoutes(app);
  routes.setupRoutes(app);
  let server: ReturnType<typeof app.listen> | undefined;
  let hosted: ReturnType<typeof Bun.serve> | undefined;
  const browsers: OwnedChrome[] = [];
  const pages: DevToolsPage[] = [];
  try {
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const secret = 'installed-viewer-fixture-secret-0123456789';
    const hostedRequests: Request[] = [];
    const bridge = Bun.serve({hostname:'127.0.0.1', port:0, idleTimeout:0, fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === '/login') return new Response('Sign in to continue.', {headers: {'Content-Type':'text/html'}});
      if (path.startsWith(base) || path === '/api/work-view/session') hostedRequests.push(request);
      return gate(request);
    }});
    hosted = bridge;
    const gate = createGate({secret, ownerUserId:owner, publicOrigin:bridge.url.origin, upstreamOrigin:origin,
      signInUrl:bridge.url.origin+'/login', posthogFetch:(async (_input: Parameters<typeof fetch>[0]) => new Response('{}')) as typeof fetch});
    const views: Array<{page: DevToolsPage; width: number; name: string}> = [];
    const localUrl = origin + '/', hostedUrl = bridge.url.origin + '/';
    for (const [name, width, height] of [['desktop', 1440, 900], ['mobile', 390, 844]] as const) {
      const browser = launchChrome('about:blank', {remoteDebugging:true, extraFlags:['--no-proxy-server', '--disable-dev-shm-usage']});
      browsers.push(browser);
      const page = await connectToPage(browser, 'about:blank');
      pages.push(page);
      await page.send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor:1, mobile: name === 'mobile'});
      if (name === 'mobile') {
        await page.send('Emulation.setTouchEmulationEnabled', {enabled:true, maxTouchPoints:5});
        expect(await page.evaluate("matchMedia('(pointer: coarse)').matches")).toBe(true);
      }
      const link = signToken(secret, {sub:owner, aud:'link', exp:Math.floor(Date.now()/1000) + width});
      for (const url of name === 'mobile' ? [localUrl, hostedUrl] : [hostedUrl, localUrl]) {
        const entryUrl = url === hostedUrl ? bridge.url.origin + '/auth?t=' + link : url;
        await page.send('Page.navigate', {url:entryUrl});
        await waitFor(page, 'location.href === ' + JSON.stringify(url));
        await shows(page, 'main h1', 'Feed');
        await shows(page, 'main', 'Waiting for your first update');
        await waitFor(page, "document.querySelectorAll('[aria-label=\"Feed connections\"] [data-live=true]').length === 2");
        const {dot, label} = await page.evaluate(`(() => {
          const status = document.querySelector('.wf-heading .wf-status');
          return {dot: getComputedStyle(status, '::before').backgroundColor, label: getComputedStyle(status).color};
        })()`);
        const [red, green, blue] = dot.match(/\d+/g).map(Number);
        expect(green).toBeGreaterThan(Math.max(red, blue));
        expect(dot).not.toBe(label);
        await shows(page, '[data-slot=app-bar]', url === hostedUrl ? owner : 'This computer');
        const nav = name === 'mobile' ? '[data-slot=bottom-bar]' : '[data-slot=app-bar] nav';
        expect(await page.evaluate(`Array.from(document.querySelectorAll('${nav} a')).filter(el => el.getClientRects().length).slice(0,4).map(el => el.textContent.trim())`))
          .toEqual(['Feed', 'Library', 'Focus', 'Review']);
        await expectInView(page, ['.wf-empty h2', '.wf-metadata > :first-child .wf-status', '.wf-metadata > :last-child .wf-status']);
        await capture(page, name, url === hostedUrl ? 'empty-hosted' : 'empty');
      }
      expect(await page.evaluate("Array.from(document.querySelectorAll('[aria-label=\"Feed perspectives\"] a'), e => e.textContent.trim())"))
        .toEqual(['For you','Projects','People','Bots','Focus','Custom']);
      expect(await page.evaluate("Boolean(document.querySelector('[data-slot=bottom-bar]').getClientRects().length)")).toBe(name === 'mobile');
      views.push({page, width, name});
    }
    const [desktop, phone] = pages;
    const tabs = '[aria-label="Feed perspectives"] a';
    await clickText(desktop, tabs, 'People');
    await shows(desktop, 'main', 'No updates match this view.');
    expect(await desktop.evaluate("document.querySelector('.wf-chips')")).toBeNull();
    await clickText(desktop, tabs, 'For you');
    await waitFor(desktop, "document.querySelectorAll('.wf-empty [data-live=true]').length === 2");
    const emptyReads = reads.length;
    upstreamLive = false;
    signalListeners.forEach(listener => listener());
    for (const {page, name} of views) {
      await waitFor(page, "document.querySelectorAll('[aria-label=\"Feed connections\"] [data-live=false]').length === 2");
      await shows(page, 'main [role=status]', 'disconnected');
      expect(await page.evaluate("document.querySelectorAll('main [data-live=true]').length")).toBe(0);
      await expectInView(page, ['.wf-heading .wf-status', '.wf-metadata > :last-child .wf-status']);
      await capture(page, name, 'disconnected-empty');
    }
    upstreamLive = true;
    signalListeners.forEach(listener => listener());
    publish([putEntry(routine)]);
    for (const {page, name} of views) {
      await shows(page, '.wf-feature', routine.headline);
      await shows(page, '.wf-cta', 'Open update');
      await waitFor(page, "document.querySelector('.wf-heading [data-live=true]') !== null");
      await expectInView(page, ['.wf-feature h3', '.wf-cta']);
      await capture(page, name, 'feed');
    }
    publish([putEntry(decision), ...assets.map(value => ({kind:'feed-asset', key:value.id, value}))]);
    for (const {page, width, name} of views) {
      await shows(page, '.wf-feature', decision.ownerAction!.text);
      await shows(page, '.wf-feature', '2 sources');
      await shows(page, '.wf-row', routine.headline);
      expect(await page.evaluate("Array.from(document.querySelectorAll('.wf-row strong'), el => el.textContent)")).toEqual([routine.headline]);
      expect(await page.evaluate("getComputedStyle(document.querySelector('main h1')).fontFamily")).toContain('Geist');
      await page.evaluate('document.fonts.ready.then(() => true)');
      expect(pageFitsTheWindow(await page.evaluate(PAGE_WIDTHS), width, {touch:name === 'mobile'})).toMatchObject(FITS_THE_WINDOW);
      expect(await page.evaluate("Boolean(document.querySelector('.wf-source-aside').getClientRects().length)")).toBe(name === 'desktop');
      if (name === 'desktop') {
        expect(await page.evaluate(`document.querySelector('[data-slot=app-bar]').getBoundingClientRect().right
          <= document.querySelector('main').getBoundingClientRect().left`)).toBe(true);
        expect(await page.evaluate(`document.querySelector('.wf-feature').getBoundingClientRect().right
          <= document.querySelector('.wf-source-aside').getBoundingClientRect().left`)).toBe(true);
      } else {
        const bottomGap = await page.evaluate("innerHeight - document.querySelector('[data-slot=bottom-bar]').getBoundingClientRect().bottom");
        expect(Math.abs(bottomGap)).toBeLessThanOrEqual(1);
      }
      await expectInView(page, ['.wf-feature h3', '.wf-card-foot a:first-child', '.wf-cta']);
      await capture(page, name, 'attention');
    }
    upstreamLive = false;
    signalListeners.forEach(listener => listener());
    for (const {page, name} of views) {
      await shows(page, '.wf-heading [role=status]', 'disconnected');
      await shows(page, '.wf-feature', decision.headline);
      await shows(page, '.wf-row', routine.headline);
      await capture(page, name, 'disconnected');
    }
    upstreamLive = true;
    signalListeners.forEach(listener => listener());
    expect(reads).toHaveLength(emptyReads);
    async function disconnectSecondary(kind: keyof typeof secondaryStreams) {
      await waitFor(desktop, "document.querySelector('.wf-heading [data-live=true]') !== null");
      const priorResumes = resumed[kind], priorReads = reads.length;
      expect(secondaryStreams[kind].size).toBeGreaterThan(0);
      for (const response of secondaryStreams[kind]) response.end();
      await shows(desktop, '.wf-heading [data-live=false]', 'Live updates disconnected');
      await waitFor(desktop, "document.querySelector('.wf-heading [data-live=true]') !== null");
      expect(resumed[kind]).toBeGreaterThan(priorResumes);
      expect(reads).toHaveLength(priorReads);
    }
    await disconnectSecondary('ranked');
    await shows(desktop, '.wf-feature', decision.headline);
    for (const [label, scope, dimension] of [['Projects', project, 'projectIds'], ['People', 'jules', 'personIds'], ['Bots', 'codex', 'agentIds'], ['Focus', 'launch', 'focusIds']]) {
      await clickText(desktop, tabs, label);
      await shows(desktop, '.wf-chips', scope);
      expect(reads.at(-1)).toBe(base+'entries?hasScope='+dimension);
      await clickText(desktop, '.wf-chips a', scope);
      await shows(desktop, 'h2', 'Updates · ' + scope);
      await shows(desktop, '.wf-row', decision.headline);
      await clickText(desktop, '.wf-filters a', 'Clear filters');
      await shows(desktop, '.wf-chips a', scope);
    }
    await waitFor(desktop, "document.querySelector('.wf-heading [data-live=true]') !== null");
    const beforeCustom = reads.length, beforeCustomStreams = subscriptions.length;
    await clickText(desktop, tabs, 'Custom');
    await shows(desktop, 'main', 'No ongoing instructions yet.');
    await waitFor(desktop, "document.querySelector('.wf-heading [data-live=true]') !== null");
    expect(reads.slice(beforeCustom).map(url => new URL(url, origin).pathname)).toEqual([base+'definitions']);
    expect(subscriptions.slice(beforeCustomStreams).map(q => q.get('collection'))).toEqual(['definitions']);
    await disconnectSecondary('definitions');
    await clickText(desktop, tabs, 'For you');
    for (const {page,name,width} of views) {
      await clickText(page,'.wf-feature a','Review update');
      await shows(page,'blockquote',originalAsk);
      await shows(page,'dt','Approval requested from');
      await waitFor(page, "[...document.querySelectorAll('dt')].some(term => term.textContent === 'Reviewed by' && term.nextElementSibling.textContent === 'No reviewer recorded')");
      await clickText(page,'#sources a','Observation');
      await shows(page,'.wf-evidence-content',observationTitle);
      await page.evaluate('window.scrollTo(0,0)');
      await page.settle();
      await expectInView(page, ['.wf-back', '.wf-detail h1', '.wf-quote blockquote', '.wf-detail .wf-actions button']);
      expect(pageFitsTheWindow(await page.evaluate(PAGE_WIDTHS), width, {touch:name === 'mobile'})).toMatchObject(FITS_THE_WINDOW);
      const bounds = await page.evaluate(`['.wf-detail', '.wf-rail'].map(selector =>
        document.querySelector(selector).getBoundingClientRect().toJSON())`);
      if (name === 'desktop') expect(bounds[0].right).toBeLessThanOrEqual(bounds[1].left);
      else expect(bounds[0].bottom).toBeLessThanOrEqual(bounds[1].top);
      await shows(page, '.wf-detail .wf-actions button:enabled', 'Mark reviewed');
      await capture(page, name, 'detail');
    }
    expect(providerCalls).toBe(0);
    expect(seen).toHaveLength(0);
    const beforeReview = reads.length;
    await clickText(desktop,'button','Mark reviewed');
    await shows(phone,'button[disabled]','Reviewed');
    expect(seen).toEqual([{entryId:decision.id, revision:'1'}]);
    publish([putEntry({...decision, body:'A fourth price tier needs approval.'})]);
    for (const page of pages) {
      await shows(page, 'main', 'A fourth price tier needs approval.');
      await shows(page, 'button:enabled', 'Mark reviewed');
      expect(await page.evaluate("document.querySelector('.wf-evidence-content')")).toBeNull();
    }
    expect(reads).toHaveLength(beforeReview);
    await clickText(phone,'button','Mark reviewed');
    await shows(desktop,'button[disabled]','Reviewed');
    expect(seen).toEqual([{entryId:decision.id,revision:'1'},{entryId:decision.id,revision:'2'}]);
    await clickText(desktop,'#sources a','Observation');
    await shows(desktop,'.wf-evidence-content',observationTitle);
    await clickText(phone,'[data-slot=bottom-bar] a','Library');
    await shows(phone,'.wf-rows',workbook.title);
    await phone.evaluate(`(() => {
      const fields = document.querySelector('.wf-filters form').elements;
      for (const [key,value] of Object.entries({project:'sales',person:'jules',agent:'codex',focus:'launch',type:'spreadsheet',since:'2026-04-01',until:'2026-04-30'})) fields.namedItem(key).value = value;
    })()`);
    await clickText(phone,'button','Apply filters');
    await waitFor(phone, "location.search.includes('wfType=spreadsheet') && document.querySelectorAll('.wf-row').length === 1");
    await shows(phone,'.wf-row',workbook.title);
    const query = new URL(reads.findLast(url => url.startsWith(base+'assets?') && url.includes('type=spreadsheet'))!, origin).searchParams;
    expect(Object.fromEntries(query)).toMatchObject({project:'sales',person:'jules',agent:'codex',focus:'launch',type:'spreadsheet',
      since:expect.any(String),until:expect.any(String)});
    await capture(phone, 'mobile', 'library-filtered');
    await phone.evaluate("document.querySelector('.wf-row').click()");
    await shows(phone,'h1',workbook.title);
    await shows(phone,'main','No saved updates mention this asset.');
    await clickText(phone,'#sources a','Observation');
    await shows(phone,'.wf-evidence-content',observationTitle);
    await capture(phone, 'mobile', 'library-evidence');
    await clickText(phone,'.wf-back','Library');
    await shows(phone,'.wf-row',workbook.title);
    expect(await phone.evaluate("document.querySelectorAll('.wf-row').length")).toBe(1);
    await phone.evaluate("document.querySelector('.wf-row').click()");
    await shows(phone,'h1',workbook.title);
    const beforeAssetScope = reads.length;
    await clickText(phone,'.wf-metadata a','sam');
    await shows(phone,'h1','Library');
    await shows(phone,'.wf-row',workbook.title);
    expect(reads.slice(beforeAssetScope).filter(url => url.startsWith(base+'assets?'))
      .map(url => Object.fromEntries(new URL(url, origin).searchParams)))
      .toEqual([{...Object.fromEntries(query), person:'sam'}]);
    await phone.evaluate("document.querySelector('.wf-row').click()");
    await clickText(phone,'#sources a','Observation');
    await shows(phone,'.wf-evidence-content',observationTitle);
    expect(providerCalls).toBe(0);
    expect(humanCopy.status()).toMatchObject({queued:0, generating:0});
    console.info('Saved entry, asset and linked evidence reads: ' + providerCalls + ' human-copy provider calls.');
    const beforeCorrection = reads.length;
    const correctedTitle = 'Four pricing changes were verified.';
    store.db.query('UPDATE observations SET title=? WHERE id=8').run(correctedTitle);
    for (const page of pages) {
      await waitFor(page, "document.querySelector('.wf-detail') && !document.querySelector('.wf-evidence-content')");
    }
    expect(reads).toHaveLength(beforeCorrection);
    for (const page of pages) {
      if (page === desktop) await clickText(page,'.wf-actions a','Open continuation');
      else await clickText(page,'#sources a','Observation');
      await shows(page,'.wf-evidence-content',correctedTitle);
      await clickText(page,'#sources a','Observation');
      await waitFor(page, "!document.querySelector('.wf-evidence-content')");
    }
    expect(reads).toHaveLength(beforeCorrection + 2);
    for (const page of pages) {
      await clickText(page,'#sources a','Observation');
      await shows(page,'.wf-evidence-content',correctedTitle);
    }
    expect(reads).toHaveLength(beforeCorrection + 4);
    // A fresh document honors its initial source link once. Restoring a
    // permission or replacing the replica cannot reuse that numeric target.
    const openedAt = await desktop.evaluate('performance.timeOrigin');
    await desktop.send('Page.reload', {ignoreCache:true});
    await waitFor(desktop, 'performance.timeOrigin !== ' + openedAt);
    await shows(desktop,'.wf-evidence-content',correctedTitle);
    const beforeRevocation = reads.length;
    store.db.query("UPDATE observations SET title='<private>withdrawn</private>' WHERE id=8").run();
    for (const page of pages) {
      await shows(page,'main','This item is unavailable.');
      expect(await page.evaluate('document.querySelector("main").innerText')).not.toContain(correctedTitle);
      expect(await page.evaluate('document.querySelector("main").innerText')).not.toContain(originalAsk);
    }
    expect(reads).toHaveLength(beforeRevocation);
    const sourceReads = () => reads.filter(url => url.includes('/sources/')).length;
    const restoredSourceIsClosed = async (page: DevToolsPage) => {
      await shows(page, '#sources a[aria-expanded=false]', 'Observation');
      await page.settle();
      expect(await page.evaluate("document.querySelector('.wf-evidence-content')")).toBeNull();
    };
    const beforeRestore = sourceReads();
    store.db.query('UPDATE observations SET title=? WHERE id=8').run(correctedTitle);
    for (const page of pages) await restoredSourceIsClosed(page);
    expect(sourceReads()).toBe(beforeRestore);
    for (const page of pages) {
      await clickText(page,'#sources a','Observation');
      await shows(page,'.wf-evidence-content',correctedTitle);
    }
    const beforeReset = sourceReads();
    store.db.exec('UPDATE work_feed_content_epoch SET id=lower(hex(randomblob(16)))');
    for (const page of pages) await restoredSourceIsClosed(page);
    expect(sourceReads()).toBe(beforeReset);
    await clickText(desktop,'.wf-quote a','Original request');
    await shows(desktop,'.wf-evidence-content',originalAsk);
    const correctedAsk = 'Compare the April price tiers before Monday.';
    store.db.query('UPDATE user_prompts SET prompt_text=? WHERE id=7').run(correctedAsk);
    await shows(desktop,'blockquote',correctedAsk);
    await shows(desktop,'#source-1 a[aria-expanded=false]','Original request');
    const beforeOriginal = sourceReads();
    await clickText(desktop,'.wf-quote a','Original request');
    await shows(desktop,'.wf-evidence-content',correctedAsk);
    expect(sourceReads()).toBe(beforeOriginal + 1);
    await clickText(phone, '[data-slot=bottom-bar] a', 'Feed');
    await clickText(phone, '[aria-label="Feed perspectives"] a', 'Custom');
    await clickText(phone, 'button', 'New instruction');
    const editor = 'textarea[name=instruction]';
    const saveInstruction = async (words: string) => {
      await waitFor(phone, 'Boolean(document.querySelector(' + JSON.stringify(editor) + '))');
      const opened = await phone.evaluate('performance.timeOrigin');
      await phone.evaluate(`document.querySelector(${JSON.stringify(editor)}).value = ${JSON.stringify(words)}`);
      await clickText(phone, 'button', 'Save instruction');
      await waitFor(phone, 'performance.timeOrigin !== ' + opened);
      await shows(phone, '.wf-definition a', words);
    };
    const beforeSelection = reads.length, beforeSelectionStreams = subscriptions.length;
    await saveInstruction('Track new pricing decisions.');
    const instruction = await phone.evaluate("new URL(location.href).searchParams.get('wfInstruction')");
    expect(instruction).toMatch(/^definition_[a-f0-9]{64}$/);
    await waitFor(phone, "document.querySelector('.wf-heading [data-live=true]') !== null");
    const selectedReads = reads.slice(beforeSelection).map(url => new URL(url, origin)).filter(url => url.pathname === base+'entries');
    expect(selectedReads.map(url => url.searchParams.get('instruction'))).toEqual([instruction]);
    const selectedStreams = subscriptions.slice(beforeSelectionStreams).filter(q => q.get('collection') === 'entries');
    expect(selectedStreams.map(q => q.get('instruction'))).toEqual([instruction]);
    const finding: FeedEntry = {...baseline, cause:'pricing-finding', purpose:instruction,
      id:workFeedEntryId(device, 'pricing-finding', instruction), headline:'New enterprise price confirmed',
      body:'The enterprise tier is ready for review.', createdAt:at, scopes:{...scopes, projectIds:['pricing', project], instructionIds:[instruction]}};
    publish([putEntry(finding)]);
    await shows(phone, '.wf-row', finding.headline);
    await phone.evaluate(`const fields = document.querySelector('.wf-filters form').elements;
      fields.namedItem('project').value = 'pricing'; fields.namedItem('person').value = 'jules';`);
    await clickText(phone, 'button', 'Apply filters');
    await waitFor(phone, "new URL(location.href).searchParams.get('wfProject') === 'pricing'");
    await clickText(phone, '.wf-row strong', finding.headline);
    await shows(phone, 'h1', finding.headline);
    const beforeFindingScope = reads.length, beforeFindingStreams = subscriptions.length;
    await clickText(phone, '.wf-metadata a', project);
    await shows(phone, 'h2', 'Findings');
    await shows(phone, '.wf-row', finding.headline);
    await waitFor(phone, "document.querySelector('.wf-heading [data-live=true]') !== null");
    expect(await phone.evaluate("document.querySelector('.wf-tabs [aria-current=page]').textContent")).toBe('Custom');
    const scopedFinding = {project, person:'jules', instruction};
    expect(reads.slice(beforeFindingScope).filter(url => url.startsWith(base+'entries?'))
      .map(url => Object.fromEntries(new URL(url, origin).searchParams))).toEqual([scopedFinding]);
    expect(subscriptions.slice(beforeFindingStreams).filter(q => q.get('collection') === 'entries')
      .map(q => Object.fromEntries(q))).toEqual([expect.objectContaining(scopedFinding)]);
    await clickText(phone, 'button', 'Edit instruction');
    await saveInstruction('Track confirmed pricing decisions.');
    expect(await phone.evaluate("new URL(location.href).searchParams.get('wfInstruction')")).toBe(instruction);
    await clickText(phone, 'button', 'Edit instruction');
    await clickText(phone, 'button', 'Delete instruction');
    await clickText(phone, 'button', 'Confirm delete');
    await shows(phone, 'main', 'No ongoing instructions yet.');
    expect(overview).toEqual([]);
    const hostedSeen = hostedRequests.find(r => new URL(r.url).pathname === base + 'seen');
    expect(hostedSeen?.headers.get('x-work-session')).toBe(owner);
    expect(hostedRequests.some(r => new URL(r.url).searchParams.get('session') === owner)).toBe(true);
    for (const request of hostedRequests.filter(r => new URL(r.url).pathname.startsWith(base))) {
      if (new URL(request.url).pathname === base + 'events') expect(new URL(request.url).searchParams.get('session')).toBe(owner);
      else expect(request.headers.get('x-work-session')).toBe(owner);
    }
    store.db.query("UPDATE observations SET title=? WHERE id=8").run(observationTitle);
    for (const {page, name} of views) {
      const library = name === 'mobile' ? bridge.url.origin + '/work?view=library' : origin + '/?view=library';
      await page.send('Page.navigate', {url:library});
      await shows(page, 'main h1', 'Library');
      await shows(page, '.wf-row', workbook.title);
      await waitFor(page, "document.querySelector('.wf-heading [data-live=true]') !== null");
      if (name === 'mobile') await clickText(page, '.wf-filters[open] summary', 'Filters');
      await expectInView(page, ['.wf-page h1', '.wf-rows .wf-row strong']);
      await capture(page, name, 'library');
    }
    await phone.evaluate("fetch('/logout', {method: 'POST', redirect: 'manual'}).then(() => window.dispatchEvent(new Event('focus')))");
    await waitFor(phone, "location.pathname === '/login' && document.body.innerText.includes('Sign in to continue.')");
    expect(await phone.evaluate('document.body.innerText')).not.toContain(workbook.title);
    expect(hostedRequests.some(r => new URL(r.url).pathname === '/api/work-view/session' && r.headers.get('x-work-session') === owner)).toBe(true);
  } finally {
    pages.forEach(page => page.close());
    await Promise.all(browsers.map(browser => browser.close()));
    await hosted?.stop(true);
    routes.close();
    if (server?.listening) {
      server.closeAllConnections();
      await new Promise<void>(resolve => server!.close(() => resolve()));
    }
    store.close();
    rmSync(dir, {recursive:true, force:true});
  }
}, 90_000);

browserTest('opens every saved evidence kind directly from a packed entry and a Library item', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'saved-feed-sources-'));
  const databasePath = join(dir, 'memory.sqlite');
  const store = new SessionStore(databasePath);
  const {report, asset, appendix, records} = saved.linkedEvidenceFixture();
  saved.evidenceRows(store.db);
  publishSharedRecords(store.db, {deviceId:saved.writer, project:saved.project, validateValue:isSharedProjectionValue, updates:records});

  let providerCalls = 0;
  const humanCopy = new HumanCopyWorker({quietMs:0, provider:async () => {
    providerCalls++;
    return {title:'Report', summary:'Ready for review.', next:'', workstreams:[]};
  }});
  const routes = new WorkViewRoutes({
    databasePath, reviewPath:join(dir,'review.json'), setupStatePath:join(dir,'setup.json'), ledgerDir:null,
    humanCopy, autoRefresh:null, focusShares:null, workFeed:{
      db:store.db, principal:() => ({deviceId:saved.writer, readerId:saved.owner, workspaceAccount:saved.owner}),
      sharedWritesEnabled:() => true, notifySeen() {},
    },
  });
  const app = express();
  const workReads: string[] = [];
  const workWrites: Array<{method: string; url: string; body: unknown}> = [];
  app.use(express.json());
  app.use((req, _res, next) => {
    if (req.path.startsWith('/api/work-view')) {
      if (req.method === 'GET') workReads.push(req.originalUrl);
      else workWrites.push({method: req.method, url: req.originalUrl, body: req.body});
    }
    next();
  });
  const bundle = process.env.CMEM_TEST_WORK_VIEW_BUNDLE || join(REPOSITORY_ROOT, 'plugin/ui/work-view');
  new ViewerRoutes(null!, null!, null!, undefined, '', resolve(bundle, '../..')).setupRoutes(app);
  routes.setupRoutes(app);
  let server: ReturnType<typeof app.listen> | undefined;
  let chrome: OwnedChrome | undefined;
  let page: DevToolsPage | undefined;
  try {
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    chrome = launchChrome('about:blank', {remoteDebugging:true});
    page = await connectToPage(chrome, 'about:blank');
    for (const [view, param, id, title, collection] of [
      ['feed', 'entry', report.id, report.headline, 'entries'],
      ['library', 'asset', asset.id, asset.title, 'assets'],
    ]) {
      await page.send('Page.navigate', {url:origin + '/?view=' + view + '&' + param + '=' + id});
      await shows(page, 'h1', title);
      for (const [index,[label,expected]] of saved.reportSources.entries()) {
        const row = '#source-' + (index + 1);
        await clickText(page, row + ' a', label);
        if (label === 'Deliverable') {
          await clickText(page, row + ' a', 'Open deliverable in Library');
          await shows(page, 'h1', expected);
          expect(await page.evaluate("new URL(location.href).searchParams.get('asset')")).toBe(appendix.id);
        } else {
          const details = row + ' .wf-evidence-content details';
          await waitFor(page, 'Boolean(document.querySelector(' + JSON.stringify(details) + '))');
          if (!await page.evaluate('document.querySelector(' + JSON.stringify(details) + ').open')) {
            await clickText(page, details + ' summary', 'Recorded fields');
          }
          await shows(page, details + '[open] pre', expected);
          expect(workReads.filter(url => url === base + collection + '/' + id + '/sources/' + index + '?revision=1')).toHaveLength(1);
        }
      }
    }
    await checkViewingCopyInvalidation(page, store, origin, dir, workReads);
    expect(workReads.filter(url => !url.startsWith(base) && url !== '/api/work-view/session')).toEqual([]);
    // The local shell counts the page opened in each document. Opening saved
    // evidence may produce only those anonymous page counts, never a work write.
    for (const request of workWrites) {
      expect(request).toEqual({method: 'POST', url: '/api/work-view/usage',
        body: {event: 'opened', view: expect.stringMatching(/^(feed|library)$/)}});
    }
    expect(store.db.query('SELECT count(*) AS n FROM work_feed_spent_causes').get()).toEqual({n:0});
    expect(humanCopy.status()).toMatchObject({queued:0, generating:0});
    expect(providerCalls).toBe(0);
    humanCopy.observe({humanRequests:[{id:'control',original:{text:'Prepare report'}}]});
    expect(providerCalls).toBe(1);
  } finally {
    page?.close();
    await chrome?.close();
    routes.close();
    if (server?.listening) {
      server.closeAllConnections();
      await new Promise<void>(resolve => server!.close(() => resolve()));
    }
    store.close();
    rmSync(dir, {recursive:true, force:true});
  }
}, 45_000);
