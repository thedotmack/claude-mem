// Shares a story with its film from a running /me, in a real browser. The other side is a stand-in on this machine.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
const [out, name, W = 1280, H = 860] = process.argv.slice(2), nap = ms => new Promise(r => setTimeout(r, ms)), port = 4500 + Math.floor(Math.random() * 400), env = process.env;
mkdirSync(out, { recursive: true });
const got = [], site = createServer(async (q, a) => {
  if (q.method === 'POST') { const c = []; for await (const x of q) c.push(x); got.push(JSON.parse(Buffer.concat(c))); return a.end('ok'); }
  a.writeHead(200, { 'content-type': 'text/html' }).end(`<body>stand-in<script>addEventListener('message', async e => { const d = e.data, b = d.film && new Uint8Array(await d.film.arrayBuffer()); const s = b && [...new Uint8Array(await crypto.subtle.digest('SHA-256', b))].map(x => x.toString(16).padStart(2, '0')).join(''); await fetch('/got', { method: 'POST', body: JSON.stringify({ type: d.type, keys: Object.keys(d).sort(), story: Object.keys(d.story).sort(), pictures: d.pictures.length, film: b ? { size: b.length, kind: d.film.type, sha: s } : null }) }); opener.postMessage({ type: 'my-space:got' }, '*'); }); opener.postMessage({ type: 'my-space:ready' }, '*');</script>`);
}).listen(4999, '127.0.0.1');
const exe = process.platform === 'win32' ? '.exe' : '', linux = process.platform === 'linux';
const [cmd, args, caps] = {
  chrome: [join(env.CHROMEWEBDRIVER || '', 'chromedriver' + exe), [`--port=${port}`], { browserName: 'chrome', 'goog:chromeOptions': { args: [linux ? '--no-sandbox' : '--disable-extensions', ...(linux ? ['--headless=new'] : []), `--window-size=${W},${H}`] } }],
  edge: [join(env.EDGEWEBDRIVER || '', 'msedgedriver' + exe), [`--port=${port}`], { browserName: 'MicrosoftEdge', 'ms:edgeOptions': { args: [`--window-size=${W},${H}`] } }],
  firefox: [join(env.GECKOWEBDRIVER || '', 'geckodriver' + exe), ['--port', String(port)], { browserName: 'firefox', 'moz:firefoxOptions': { args: linux ? ['-headless'] : [] } }],
  safari: ['safaridriver', ['-p', String(port)], { browserName: 'safari' }],
}[name];
const driver = spawn(cmd, args, { stdio: 'ignore' }); driver.on('error', e => { console.log(name, 'NO DRIVER', e.message); process.exit(1); });
const call = async (method, path, body) => { const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }); const j = await r.json(); if (j.value?.error) throw new Error(`${path.split('/').slice(3).join('/')}: ${j.value.error} ${j.value.message}`.slice(0, 500)); return j.value; };
let base, failed = false, home, n = 0;
const js = (script, ...a) => call('POST', `${base}/execute/sync`, { script, args: a });
const press = async (css, text) => { await js(`const e = [...document.querySelectorAll(arguments[0])].find(x => !arguments[1] || x.textContent.includes(arguments[1])); document.querySelectorAll('[data-hit]').forEach(x => x.removeAttribute('data-hit')); e?.setAttribute('data-hit', ''); e?.scrollIntoView({ block: 'center' })`, css, text || ''); await nap(300); const el = await call('POST', `${base}/element`, { using: 'css selector', value: '[data-hit]' }); await call('POST', `${base}/element/${Object.values(el)[0]}/click`, {}); await nap(500); };
const shot = async what => writeFileSync(`${out}/${name}-${W}-${++n}-${what}.png`, Buffer.from(await call('GET', `${base}/screenshot`), 'base64'));
const say = (...a) => console.log(name, W, ...a), is = (what, ok, more = '') => { say(ok ? 'ok  ' : 'BAD ', what, more); if (!ok) failed = true; };
const sw = () => js(`const s = document.querySelector('#share [data-f="film"]'); return s && { on: s.getAttribute('aria-checked'), text: s.innerText.replace(/\\n+/g, ' | '), focus: s === document.activeElement }`);
const ready = async () => { for (let i = 0; i < 40; i++) { const v = await js(`const v = document.querySelector('#share video'); return v && { s: v.readyState, w: v.videoWidth, d: v.duration, spill: document.documentElement.scrollWidth - innerWidth }`); if (v?.w) return v; await nap(250); } return null; };
const go = async () => { const had = got.length; await press('#share [data-f="go"]'); for (let i = 0; i < 120 && got.length === had; i++) await nap(250); const tabs = await call('GET', `${base}/window/handles`); for (const t of tabs) if (t !== home) { await call('POST', `${base}/window`, { handle: t }); await call('DELETE', `${base}/window`); } await call('POST', `${base}/window`, { handle: home }); return got.length > had ? got.at(-1) : null; };
const open = async id => { await call('POST', `${base}/url`, { url: `http://localhost:${env.CLAUDE_MEM_WORKER_PORT}/me` }); await nap(2500); await press(`[data-f="s-${id}"]`); await nap(1000); for (let i = 0; i < 12 && !await js(`return !!document.querySelector('.fin')`); i++) { await js(`document.querySelector('[data-v="n"]')?.click()`); await nap(500); } await press('.fin button', 'Share'); await nap(1500); };
const path = join(env.CLAUDE_MEM_PERSONAL_AI_DIR, 'films/missing-sock.mp4'), real = readFileSync(path), sha = createHash('sha256').update(real).digest('hex');
try {
  for (let i = 0; i < 40; i++) { if (await fetch(`http://127.0.0.1:${port}/status`).then(r => r.ok, () => false)) break; await nap(500); }
  const s = await call('POST', '/session', { capabilities: { alwaysMatch: caps } }); base = `/session/${s.sessionId}`; say('version', s.capabilities.browserVersion);
  await call('POST', `${base}/window/rect`, { width: +W, height: +H }).catch(e => say('size', e.message)); home = await call('GET', `${base}/window`);
  await call('POST', `${base}/url`, { url: `http://localhost:${env.CLAUDE_MEM_WORKER_PORT}/me` }); await nap(3000);
  await open('missing-sock'); await press('#share .kind', 'As it is');
  const v = await ready(); is('the film shows', !!v && v.spill <= 0, JSON.stringify(v)); let t = await sw(); is('as it is starts on', t?.on === 'true', JSON.stringify(t)); await js(`document.querySelector('#share [data-f="film"]').scrollIntoView({ block: 'center' })`); await nap(2500); say('state', JSON.stringify(await js(`const v = document.querySelector('#share video'); return { s: v.readyState, t: v.currentTime, src: v.currentSrc, preload: v.preload }`))); await shot('as-is'); if (env.VARIANTS) for (const [k, code] of [['auto', `v.preload = 'auto'; v.load()`], ['auto-plain', `v.preload = 'auto'; v.src = v.src.split('#')[0]`], ['meta-seek', `v.preload = 'metadata'; v.src = v.src.split('#')[0]; v.onloadedmetadata = () => { v.currentTime = .1 }`]]) { await js(`const v = document.querySelector('#share video'); ${code}`); await nap(3000); say(k, JSON.stringify(await js(`const v = document.querySelector('#share video'); return { s: v.readyState, t: v.currentTime }`))); await shot('v-' + k); }
  is('nothing went out before the press', got.length === 0);
  let g = await go(); is('the whole film goes along', g?.film?.sha === sha && g.film.size === real.length, JSON.stringify(g)); is('the switch itself is not sent', !g?.story.includes('film'));
  await press('#share [data-f="film"]'); t = await sw(); is('it switches off and keeps its place', t.on === 'false' && t.focus, JSON.stringify(t)); g = await go(); is('and then no film goes', g && !g.film, JSON.stringify(g));
  await press('#share button', 'Back'); await press('#share .kind', 'Cleaned'); await ready(); t = await sw(); is('cleaned starts off', t?.on === 'false', JSON.stringify(t)); await js(`document.querySelector('#share [data-f="film"]').scrollIntoView({ block: 'center' })`); await nap(400); await shot('cleaned'); g = await go(); is('no film with cleaned', g && !g.film, JSON.stringify(g));
  await press('#share [data-f="film"]'); g = await go(); is('unless they turn it on', g?.film?.sha === sha);
  copyFileSync(path, path + '.keep'); appendFileSync(path, Buffer.alloc(52 * 1024 * 1024 - real.length)); await nap(500); const had = got.length; await open('missing-sock'); await press('#share .kind', 'As it is'); await press('#share [data-f="go"]'); await nap(4000); await call('POST', `${base}/window`, { handle: home }); const note = await js(`return document.querySelector('#share .go .note')?.textContent`); is('a film too big is explained', /over 50 MB/.test(note) && got.length === had, note); is('and its tab is closed', (await call('GET', `${base}/window/handles`)).length === 1); await shot('too-big'); copyFileSync(path + '.keep', path);
  await open('dinosaur-game'); await press('#share .kind', 'As it is'); is('no film, no switch', !await sw() && !await js(`return !!document.querySelector('#share video')`)); g = await go(); is('a story with no film still goes', g && !g.film && !g.keys.includes('film'), JSON.stringify(g));
} catch (e) { failed = true; say('FAILED', e.message); await shot('failed').catch(() => {}); }
if (base) await call('DELETE', base).catch(() => {}); driver.kill(); try { copyFileSync(path + '.keep', path); } catch {} site.closeAllConnections(); process.exit(failed ? 1 : 0);
