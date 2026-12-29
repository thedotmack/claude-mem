// The page's view of the folder. The files are the only copy: every pick is written
// straight into me.md or choices.md, and a change made anywhere else shows up here.
import { addEntry, addLine, asked, PEOPLE, plain, readChoices, readMe, setImportant, setNow, writeChoices } from './core.mjs';

/** Where the worker serves things. The only two addresses the page knows. */
export const BASE = { app: '/personal-ai/', api: '/api/me/' };

/* Some people lock Claude-Mem with a token. It arrives once in the address, then stays in this tab only. */
const KEY = 'claude-mem.local-api-token', here = new URL(location.href);
if (here.searchParams.has('token')) { sessionStorage.setItem(KEY, here.searchParams.get('token')); here.searchParams.delete('token'); history.replaceState(null, '', here); }
const token = sessionStorage.getItem(KEY), signed = (h = {}) => token ? { ...h, 'X-Claude-Mem-Token': token } : h;
const withToken = src => token ? src + (src.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(token) : src;
/** The address of one of the owner's pictures. */
// The example's pictures ship beside it. Everyone else's are in their own folder.
export const pictureUrl = src => src.startsWith('blob:') ? src : db.example ? `${BASE.app}example/pictures/${encodeURIComponent(src.split('?')[0].split('/').pop())}` : withToken(src.startsWith(BASE.api) ? src : BASE.api + 'pictures/' + encodeURIComponent(src));
const wait = ms => new Promise(r => setTimeout(r, ms));

const subs = new Set(), files = { me: { text: '', rev: '' }, choices: { text: '', rev: '' } };
export const db = { menu: null, stories: [], films: {}, page: { seen: {}, notes: {}, photos: {}, hidden: {} }, looks: { words: {}, found: {}, painted: {} }, example: false, canStart: false, state: 'loading', can: {}, painting: null, missing: 0, broken: [], exposed: false, locked: false };
export const onChange = f => subs.add(f);
const tell = () => subs.forEach(f => f());
const ask = async (path, method = 'GET', body, type = 'application/json') => {
  for (let i = 0; ; i++) { // 503 means Claude-Mem is still starting
    const r = await fetch(BASE.api + path, { method, cache: 'no-store', headers: signed(method === 'GET' ? {} : { 'content-type': type, 'x-personal-ai': '1' }), body });
    if (r.status !== 503 || i >= 8) return r;
    await wait(Math.min(2000, 300 * (i + 1)));
  }
};
const api = async (path, method, body) => {
  const r = await ask(path, method, body && JSON.stringify(body));
  if (!r.ok && r.status !== 409) throw new Error(String(r.status));
  return { status: r.status, ...(await r.json()) };
};
const take = s => {
  if (s.exists === false) return location.reload(); // the folder was taken away
  files.me = s.me; files.choices = s.choices; db.stories = s.stories.filter(x => x?.id && Array.isArray(x.cards)); db.films = s.films || {}; db.broken = s.broken || []; Object.assign(db.page, s.page); Object.assign(db.looks, s.looks); db.can = s.can || {}; db.painting = s.painting || null; db.missing = s.missing || 0;
};

export async function open() {
  db.menu = await (await fetch(BASE.app + 'menu.json', { headers: signed() })).json();
  let s = null; try { s = await api('state'); } catch (e) { db.locked = e.message === '401'; }
  if (s && s.exists !== false) { take(s); db.example = false; db.state = 'saved'; watch(); return; }
  // no folder yet: show the example life, and keep changes only until the page is closed
  const get = f => fetch(BASE.app + 'example/' + f, { headers: signed() }).then(r => r.ok ? r.text() : '').catch(() => '');
  files.me.text = await get('me.md'); db.stories = JSON.parse(await get('stories.json') || '[]'); Object.assign(db.looks, JSON.parse(await get('looks.json') || '{}'));
  db.example = true; db.state = 'example'; db.canStart = !!s;
  db.about = files.me.text.split('\n').find(line => /^[A-Za-z]/.test(line)) || ''; // whose life it is, in the file's own words
}
/** Makes the owner's folder, then opens it. */
export async function begin() {
  db.exposed = (await api('start', 'POST', {})).hidesPasswords === false;
  db.stories = []; db.films = {}; db.page = { seen: {}, notes: {}, photos: {}, hidden: {} }; db.looks = { words: {}, found: {}, painted: {} };
  await open();
}
function watch() {
  const es = new EventSource(withToken(BASE.api + 'watch'));
  es.onmessage = async () => { try { take(await api('state')); if (db.state === 'failed') db.state = 'saved'; tell(); } catch {} };
  es.onopen = () => { if (db.state === 'away') { db.state = 'saved'; es.onmessage(); } };
  es.onerror = () => {
    if (db.state === 'saved') { db.state = 'away'; tell(); }
    // A no while Claude-Mem starts again ends an EventSource for good, so make a new one.
    if (es.readyState === EventSource.CLOSED) setTimeout(watch, 3000);
  };
}
/* One change at a time. If the file moved on meanwhile, the same change is made again on the newer one. */
let line = Promise.resolve();
const edit = (name, fn) => {
  files[name].text = fn(files[name].text); // shown right away
  if (db.example) return Promise.resolve(true);
  return line = line.then(async () => {
    try {
      let now = files[name].rev ? await api('file/' + name) : { text: '', rev: '' };
      for (let i = 0; i < 5; i++) {
        const text = fn(now.text), done = await api('file/' + name, 'PUT', { text, rev: now.rev });
        if (done.status !== 409) { files[name] = { text, rev: done.rev }; return true; }
        now = done;
      }
      throw new Error('busy');
    } catch { db.state = 'failed'; tell(); return false; }
  });
};
const keep = patch => { for (const [k, v] of Object.entries(patch)) Object.assign(db.page[k], v); if (db.example) return Promise.resolve(true); return api('page', 'PATCH', patch).then(() => true, () => { db.state = 'failed'; tell(); return false; }); };
const used = (entry, kind) => { if (!db.example) api('used', 'POST', { entry, kind }).catch(() => {}); };

/* ---------- reading ---------- */
let cache = {};
export function me() {
  if (cache.t === files.me.text) return cache.v;
  const v = readMe(files.me.text);
  for (const s of v.sections) for (const e of s.entries) if (s.title === PEOPLE) {
    const m = e.now.match(/^([^.]*\d{4}[^.]*|now|missed|constant[^.]*)\.\s*(.*)$/i);
    e.span = m ? m[1] : ''; e.who = m ? m[2] : e.now; e.known = e.lines.some(l => l.includes('I said who they are'));
  }
  cache = { t: files.me.text, v }; return v;
}
export const entries = () => me().sections.flatMap(s => s.entries);
export const choices = () => readChoices(files.choices.text, db.menu);
export const answered = () => asked(files.choices.text, db.menu);
export const fileText = name => files[name].text;

/* ---------- changing ---------- */
export const star = (e, on) => { used(e.id, on ? 'important' : 'not important'); return edit('me', t => setImportant(t, e.id, on)); };
export const say = (e, words, now) => { used(e.id, 'said'); return edit('me', t => {
  // what it said before moves into the dated line, so nothing is lost
  const was = readMe(t).sections.flatMap(s => s.entries).find(x => x.id === e.id)?.now, gone = now?.now && was && plain(now.now) !== was ? ` Before that: ${was}` : '';
  return addLine(now ? setNow(t, e.id, now) : t, e.id, words + gone); }); };
export const add = (name, who) => { let id; const p = edit('me', t => { const r = addEntry(t, PEOPLE, { name, now: who }); id = r.id; return setImportant(addLine(r.text, id, who ? `I said who they are: ${who.replace(/\.$/, '')}.` : 'I added them.'), id, true); }); return { id, saved: p }; };
export const opened = id => used(id, 'opened');
export const choose = set => edit('choices', t => writeChoices(t, db.menu, set));
export const seen = id => keep({ seen: { [id]: true } });
export const note = (id, text) => keep({ notes: { [id]: text } });
export const photo = async (id, blob) => {
  if (db.example) { db.page.photos[id] = URL.createObjectURL(blob); return true; }
  const r = await ask('photo?for=' + encodeURIComponent(id), 'POST', blob, 'image/jpeg');
  if (!r.ok) return false; db.page.photos[id] = (await r.json()).src; return true;
};
/** Did they ask for simple drawings, or for nothing yet? */
export const drawn = () => !db.example && [null, 'shapes'].includes(choices().pictures);
/* A painting from their cmem.ai plan, or a matching photo, for a few plain words. Asked once, then remembered in looks.json. */
const asking = new Map(), lines = [Promise.resolve(), Promise.resolve()]; let soon, turn = 0;
/* Two at a time, so a star or a lock never waits behind a page full of pictures. */
const inLine = go => { const n = turn++ % lines.length; return lines[n] = lines[n].then(go, go); };
export function find(look) {
  if (drawn()) return Promise.resolve(null);
  const chose = choices().pictures, had = db.looks.found[look] || null, paints = chose === 'cmem' && db.can.cmem > 0;
  if (db.example || !db.can.photos || !['photos', 'cmem'].includes(chose) || (had && !paints)) return Promise.resolve(had);
  const key = (paints ? 'paint ' : '') + look; // a plan that turns up later asks once more
  if (!asking.has(key)) asking.set(key, inLine(() => choices().pictures === chose ? api('look', 'POST', { look }) : {}).then(r => { if (!r.src) return had; db.looks[r.link === undefined ? 'painted' : 'found'][look] = r; clearTimeout(soon); soon = setTimeout(tell, 400); return r; }, () => had));
  return asking.get(key);
}

/** Sharing on my-space.ai: with nothing, what's up and what's switched on. Else 'ready', 'like' or 'take-down'. */
export const sharing = (act, body) => api('sharing' + (act ? '/' + act : ''), act ? 'POST' : 'GET', body).then(r => 'ok' in r ? r.ok : r);

/** The owner's page on my-space.ai, like my-space.ai/name. Empty until something of theirs is up there. */
export const myPage = () => db.example ? Promise.resolve('') : sharing().then(({ live }) => /^[\w-]+$/.test(live?.name || '') && (live.stories.some(s => !s.hidden) || live.shelves.length) ? `my-space.ai/${live.name}` : '').catch(() => '');

/** Paints what's missing, the way the owner chose. */
export const paint = () => api('paint', 'POST', {}).then(s => { db.painting = s.painting; tell(); return true; }, () => false);
