// Share, both kinds, the live last look (never its Post button), and the public page, in a real Chrome.
import { readFileSync, existsSync } from 'node:fs';
const out = process.argv[2], dir = process.env.CLAUDE_MEM_PERSONAL_AI_DIR, nap = ms => new Promise(r => setTimeout(r, ms));
const tabs = async () => (await (await fetch('http://127.0.0.1:9333/json')).json()).filter(t => t.type === 'page');
async function attach(tab) {
  const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
  let n = 0; const wait = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) wait.get(m.id)?.(m.result ?? m.error); else if (m.method === 'Runtime.exceptionThrown') console.log('PAGE ERROR', m.params.exceptionDetails.exception?.description?.slice(0, 300)); else if (m.method === 'Log.entryAdded') console.log('LOG', m.params.entry.level, m.params.entry.text.slice(0, 200)); };
  const send = (method, params = {}) => new Promise(r => { wait.set(++n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable');
  return { send, js: async expression => (await send('Runtime.evaluate', { expression, awaitPromise: true, userGesture: true, returnByValue: true })).result?.value,
    size: (width, height, mobile) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile }),
    shot: async name => { const { data } = await send('Page.captureScreenshot'); await Bun.write(`${out}/${name}.png`, Buffer.from(data, 'base64')); console.log('picture', name); } };
}
const app = await attach((await tabs())[0]);
const wide = `document.documentElement.scrollWidth > innerWidth || [...document.querySelectorAll('dialog[open], dialog[open] *')].some(e => e.getBoundingClientRect().right > innerWidth + 1)`;
for (const [name, w, h, mobile] of [['phone', 390, 844, true], ['small', 320, 640, true], ['desktop', 1280, 800, false]]) {
  await app.size(w, h, mobile); await app.send('Page.navigate', { url: 'http://localhost:39777/me' }); await nap(3000); await app.shot(`${name}-0`);
  const ids = await app.js(`[...document.querySelectorAll('[data-f^="s-"]')].map(b => b.dataset.f).join()`); console.log(name, 'stories', ids);
  const pick = ids.split(',').find(i => i !== 's-dinosaur-game');
  await app.js(`document.querySelector('[data-f="${pick}"]').click()`); await nap(800);
  for (let i = 0; i < 25 && !await app.js(`!!document.querySelector('.fin')`); i++) { await app.js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`); await nap(200); }
  await nap(700); await app.shot(`${name}-1-end`); console.log(name, 'end spills:', await app.js(wide));
  await app.js(`[...document.querySelectorAll('.fin button')].find(b => b.textContent === 'Share').click()`); await nap(1500); await app.shot(`${name}-2-kinds`); console.log(name, 'kinds spills:', await app.js(wide));
  await app.js(`document.querySelector('[data-f="as-is"]').click()`); await nap(1200); await app.shot(`${name}-3-as-is`); console.log(name, 'as-is spills:', await app.js(wide));
  await app.js(`document.querySelector('#share [data-f="back"]').click()`); await nap(400);
  await app.js(`document.querySelector('[data-f="cleaned"]').click()`); await nap(1200); await app.shot(`${name}-4-cleaned`); console.log(name, 'cleaned:', (await app.js(`document.querySelector('.cards').innerText`)).replace(/\n+/g, ' | ').slice(0, 900));
  if (name === 'small') continue;
  await app.js(`document.querySelector('[data-f="go"]').click()`); await nap(12000);
  console.log(name, 'note:', await app.js(`document.querySelector('.note')?.textContent`)); await app.shot(`${name}-5-handed`);
  await nap(500); const other = (await tabs()).findLast(t => t.url.startsWith('https://cmem.ai/'));
  if (!other) console.log('NO TAB'); else { const last = await attach(other); await last.size(w, h, mobile); await nap(1200); await last.shot(`${name}-6-last-look`); console.log(name, 'last look:', (await last.js(`document.body.innerText`)).replace(/\n+/g, ' | ').slice(0, 700)); await fetch(`http://127.0.0.1:9333/json/close/${other.id}`); await nap(1500); }
  await app.send('Page.navigate', { url: 'http://localhost:39777/me' }); await nap(2500);
  await app.js(`document.querySelector('[data-f="public"]').click()`); await nap(2500); await app.shot(`${name}-7-page`); console.log(name, 'page spills:', await app.js(wide));
}
const saved = JSON.parse(readFileSync(`${dir}/sharing.json`, 'utf8')); console.log('sharing.json has a key:', /^space_/.test(saved.key), 'shared:', Object.keys(saved.shared).join());
console.log('gitignore:', readFileSync(`${dir}/.gitignore`, 'utf8').trim().split('\n').join(' '));
process.exit(0);
