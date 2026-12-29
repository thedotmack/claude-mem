// Opens the story in a real browser while its film is being made, then plays it.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [out, name, W = 1280, H = 860, making = ''] = process.argv.slice(2), nap = ms => new Promise(r => setTimeout(r, ms)), port = 4500 + Math.floor(Math.random() * 400);
mkdirSync(out, { recursive: true });
const env = process.env, exe = process.platform === 'win32' ? '.exe' : '', linux = process.platform === 'linux';
const [cmd, args, caps] = {
  chrome: [join(env.CHROMEWEBDRIVER || '', 'chromedriver' + exe), [`--port=${port}`], { browserName: 'chrome', 'goog:chromeOptions': { args: [linux ? '--no-sandbox' : '--disable-extensions', ...(linux ? ['--headless=new'] : []), `--window-size=${W},${H}`] } }],
  edge: [join(env.EDGEWEBDRIVER || '', 'msedgedriver' + exe), [`--port=${port}`], { browserName: 'MicrosoftEdge', 'ms:edgeOptions': { args: [`--window-size=${W},${H}`] } }],
  firefox: [join(env.GECKOWEBDRIVER || '', 'geckodriver' + exe), ['--port', String(port)], { browserName: 'firefox', 'moz:firefoxOptions': { args: linux ? ['-headless'] : [] } }],
  safari: ['safaridriver', ['-p', String(port)], { browserName: 'safari' }],
}[name];
const driver = spawn(cmd, args, { stdio: 'ignore' }); driver.on('error', e => { console.log(name, 'NO DRIVER', e.message); process.exit(1); });
const call = async (method, path, body) => { const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }); const j = await r.json(); if (j.value?.error) throw new Error(`${path.split('/').slice(3).join('/')}: ${j.value.error} ${j.value.message}`.slice(0, 500)); return j.value; };
let base, failed = false;
const js = (script, ...a) => call('POST', `${base}/execute/sync`, { script, args: a });
const press = async css => { const el = await call('POST', `${base}/element`, { using: 'css selector', value: css }); await call('POST', `${base}/element/${Object.values(el)[0]}/click`, {}); };
let n = 0; const shot = async what => writeFileSync(`${out}/${name}-${W}-${++n}-${what}.png`, Buffer.from(await call('GET', `${base}/screenshot`), 'base64'));
const say = (...a) => console.log(name, W, ...a), url = `http://localhost:${env.CLAUDE_MEM_WORKER_PORT}/me`;
const last = async () => { await press('[data-f="s-missing-sock"]'); await nap(1000); for (let i = 0; i < 2; i++) { await js(`document.querySelector('[data-v="n"]')?.click()`); await nap(700); } };
try {
  for (let i = 0; i < 40; i++) { if (await fetch(`http://127.0.0.1:${port}/status`).then(r => r.ok, () => false)) break; await nap(500); }
  const s = await call('POST', '/session', { capabilities: { alwaysMatch: caps } }); base = `/session/${s.sessionId}`; say('version', s.capabilities.browserVersion);
  await call('POST', `${base}/window/rect`, { width: +W, height: +H }).catch(e => say('size', e.message));
  await call('POST', `${base}/url`, { url }); await nap(3000); await call('POST', `${base}/url`, { url }); await nap(2000);
  if (making) {
    await last(); await shot('being-made'); say('while it is made:', await js(`return document.querySelector('.fin')?.innerText.replace(/\\n+/g, ' | ')`)); await js(`document.querySelector('[data-v="x"]').click()`); await nap(800);
    await js(`window.toasts = []; new MutationObserver(() => toasts.push(document.querySelector('#toast').textContent)).observe(document.querySelector('#toast'), { childList: true, characterData: true, subtree: true })`);
    const t0 = Date.now(), child = spawn(process.execPath, ['dist/npx-cli/index.js', 'me', 'film', 'make', 'missing-sock'], { stdio: 'inherit' });
    say('make said', await new Promise(r => child.on('close', r)), 'after', Math.round((Date.now() - t0) / 1000), 's'); await nap(900); await shot('ready'); await nap(1500); say('toasts:', JSON.stringify(await js('return toasts')));
  }
  await js(`const real = fetch; window.fetch = (u, o) => String(u).endsWith('/sharing') && !o?.method?.match(/post/i) ? Promise.resolve(new Response(JSON.stringify({ key: 'x', likes: {}, refs: {}, live: { name: 'thegreenbikelady', stories: [{ hidden: false }], shelves: [] } }), { headers: { 'content-type': 'application/json' } })) : real(u, o)`);
  await press('[data-f="s-missing-sock"]'); await nap(1500); await shot('card');
  await press('[data-v="own-film"]'); await nap(4000);
  const where = () => js(`const v = document.querySelector('.screen video'); return v ? { at: +v.currentTime.toFixed(2), paused: v.paused, length: v.duration, size: [v.videoWidth, v.videoHeight], sound: v.webkitAudioDecodedByteCount ?? v.mozHasAudio, box: [v.clientWidth, v.clientHeight], view: [innerWidth, innerHeight], links: [...document.querySelectorAll('.with a:not([hidden])')].map(a => a.textContent + ' ' + a.href + ' ' + a.download), spill: document.documentElement.scrollWidth - innerWidth } : document.querySelector('.stage').innerText`);
  const one = await where(); say('playing', JSON.stringify(one)); if (!(one.at > 1)) { failed = true; say('DID NOT PLAY'); } await shot('film');
  await js(`document.querySelector('.screen video').currentTime = 40`); await nap(2500); const two = await where(); say('after a jump to 40', JSON.stringify(two)); if (!(two.at > 40)) { failed = true; say('DID NOT JUMP'); }
  await js(`const v = document.querySelector('.screen video'); v.pause(); v.currentTime = v.duration - 1`); await nap(1500); await shot('ending');
  await press('.screen [data-v="x"]'); await nap(700); say('back on the card:', await js(`return !!document.querySelector('.words') && !document.querySelector('.screen video')`));
  await js(`for (let i = 0; i < 2; i++) document.querySelector('[data-v="n"]')?.click()`); await nap(1000); await shot('end'); say('the last screen:', await js(`return document.querySelector('.fin .row')?.innerText.replace(/\\n+/g, ' | ')`), 'spill', await js('return document.documentElement.scrollWidth - innerWidth'));
} catch (e) { failed = true; say('FAILED', e.message); await shot('failed').catch(() => {}); }
if (base) await call('DELETE', base).catch(() => {}); driver.kill(); process.exit(failed ? 1 : 0);
