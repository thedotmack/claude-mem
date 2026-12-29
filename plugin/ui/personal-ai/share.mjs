// Share a story on my-space.ai, as it is or cleaned of personal details, and pick what the public page shows.
// Everything here happens on this computer. my-space.ai gets the finished cards, in the browser, and shows them once
// more. Nothing is public until the owner presses Post there.
import * as d from './data.mjs';
import { PEOPLE } from './core.mjs';
import { drawing } from './looks.mjs';
import { draft, finished, heads, like, read, retype } from './clean.mjs';
import { rules } from './share-rules.mjs';

const POST = 'https://cmem.ai/space/post', FILM_MAX = 50 * 1024 * 1024;
const h = (tag, props, ...kids) => { const [t, ...cls] = tag.split('.'), el = document.createElement(t || 'div'); if (cls.length) el.className = cls.join(' '); for (const [k, v] of Object.entries(props || {})) { if (v == null || v === false) continue; if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (k in el) el[k] = v; else el.setAttribute(k, v === true ? '' : v); } el.append(...kids.flat(9).filter(k => k != null && k !== false)); return el; };
const list = a => a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a.at(-1)}`, some = a => a.length > 4 ? `${a.slice(0, 3).join(', ')} and ${a.length - 3} more` : list(a), many = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const D = h('dialog', { id: 'share', 'aria-labelledby': 'share-title' }); document.head.append(h('link', { rel: 'stylesheet', href: '/personal-ai/share.css' })); document.body.append(D);
D.addEventListener('close', () => { D.replaceChildren(); back?.isConnected && back.focus(); });
let back = null, state = null;
const X = () => h('button.x', { 'aria-label': 'Close', onclick: () => D.close() }, '×');
const show = (...kids) => { const y = D.dataset.keep ? D.scrollTop : 0, f = D.contains(document.activeElement) && document.activeElement.dataset.f; delete D.dataset.keep; D.replaceChildren(X(), h('div.sh', null, kids)); if (!D.open) { back = document.activeElement; D.showModal(); } D.scrollTop = y; if (f) D.querySelector(`[data-f="${CSS.escape(f)}"]`)?.focus({ preventScroll: true }); };
const say = (el, text) => { el.textContent = text; el.hidden = !text; };
/** me.md's people and pets, the way the cleaning wants them. */
const people = () => d.me().sections.flatMap(s => s.entries.map(e => ({ name: e.name, who: e.who ?? e.now, person: s.title === PEOPLE || /family|friends/i.test(s.title) })));
const law = () => rules(d.fileText('me'), d.fileText('choices'), d.db.menu);
const load = () => d.sharing().then(s => state = s, () => state = null);
const upOf = story => state?.live?.stories.find(x => x.ref === state.refs[story.id]);

/* ---------- pictures, ready to go ---------- */
const image = src => new Promise((yes, no) => { const i = new Image(); i.onload = () => yes(i); i.onerror = no; i.src = src; });
const blob = (canvas, q = .82) => new Promise(yes => canvas.toBlob(b => b?.type === 'image/webp' ? yes(b) : canvas.toBlob(yes, 'image/jpeg', q), 'image/webp', q));
/** Drawn again on a canvas, so a photo's place, time and camera stay here. */
async function render(src, w, ht) {
  const i = await image(src), iw = i.naturalWidth || w, ih = i.naturalHeight || ht, c = document.createElement('canvas'), k = ht ? Math.max(w / iw, ht / ih) : Math.min(1, w / Math.max(iw, ih));
  c.width = ht ? w : Math.round(iw * k); c.height = ht ?? Math.round(ih * k);
  c.getContext('2d').drawImage(i, (c.width - iw * k) / 2, ht ? (c.height - ih * k) * .3 : 0, iw * k, ih * k); return blob(c);
}
async function lookPicture(look, deep, pop) {
  const painted = !d.drawn() && d.db.looks.painted[look], photo = !painted && await d.find(look).catch(() => null);
  if (painted) return { blob: await render(d.pictureUrl(painted.src || painted), 720, 1280) };
  if (photo) return { blob: await render(d.pictureUrl(photo.src), 720, 1280), ...(photo.link && { by: photo.by || 'Wikimedia Commons', link: photo.link }) }; // a painting from their plan has no photographer
  const svg = drawing(look, deep, pop); svg.setAttribute('width', 720); svg.setAttribute('height', 1280);
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
  try { return { blob: await render(url, 720, 1280) }; } finally { URL.revokeObjectURL(url); }
}
/** The finished story with its pictures numbered, the way my-space.ai reads it. */
async function pack(dr) {
  const s = finished(dr), pictures = [], seen = new Map();
  const add = async (key, make) => { if (!seen.has(key)) { const p = await make(); pictures.push(p.blob); seen.set(key, { ...p, n: pictures.length }); } return seen.get(key); };
  for (const c of s.cards) {
    if (c.look) { const p = await add('look:' + c.look, () => lookPicture(c.look, s.deep, s.pop)); c.art = p.n; if (p.by) { c.by = p.by; c.link = p.link; } delete c.look; }
    if (c.photos) c.photos = await Promise.all(c.photos.map(async p => ({ n: (await add('photo:' + p.src, async () => ({ blob: await render(d.pictureUrl(p.src), 1080) }))).n, wide: p.wide, cap: p.cap })));
  }
  return { story: s, pictures };
}

async function filmFile(src) {
  const r = await fetch(src); if (!r.ok) throw new Error('film');
  const b = await r.blob(); if (b.size > FILM_MAX) throw new Error('big'); return b; // long films used to run over
}

/* ---------- handing it over ---------- */
/** Opens my-space.ai's last look and gives it what's ready. `make` runs while the page opens. */
async function handOver(kind, ready, make, note) {
  const w = window.open(POST, '_blank'); // right on the press, or the browser blocks it
  if (!w) return say(note, 'Your browser blocked the new tab. Allow it for this page, then press again.');
  const at = new URL(POST).origin; let waiting = true, asked = false, data = null, got = false;
  const send = () => asked && data && w.postMessage(data, at);
  const hear = async e => {
    if (e.source !== w || e.origin !== at) return;
    if (e.data?.type === 'my-space:ready') { asked = true; send(); }
    if (e.data?.type === 'my-space:got') { got = true; say(note, 'It’s open in the other tab. Nothing is public until you press the button there.'); }
    if (e.data?.type === 'my-space:posted') { removeEventListener('message', hear); waiting = false; await load(); D.open && (kind === 'story' ? again?.() : page()); }
  };
  addEventListener('message', hear); say(note, 'Getting the pictures ready…');
  try {
    const mine = await d.sharing('ready', ready); if (!mine?.key) throw new Error('locked');
    data = { ...await make(), v: 1, key: mine.key, ref: mine.ref }; send();
    setTimeout(() => waiting && !got && say(note, 'my-space.ai didn’t answer. Close that tab and try again.'), 20_000);
  } catch (e) { removeEventListener('message', hear); w.close(); say(note, e.message === 'locked' ? 'This one is locked, so it stays here.' : e.message === 'big' ? 'This film is over 50 MB, too big for my-space.ai. Ask Claude to make it again, or turn the film off.' : 'That didn’t work. Try again in a moment.'); }
}

/* ---------- one story ---------- */
let again = null;
export async function share(story) {
  const block = law().storyBlock(story);
  if (block) return show(h('h2', { id: 'share-title' }, story.title), h('p.lead', null, `${block} is locked on the Privacy tab, so this story stays on your computer. Unlock it there if you want to share this one.`));
  const versions = { cleaned: draft(story, people(), 'cleaned'), 'as-is': draft(story, people(), 'as-is') };
  again = () => choose(story, versions); again(); await load(); if (D.open && again && D.querySelector('.kinds')) again();
}
function choose(story, v) {
  const c = heads(v.cleaned), a = heads(v['as-is']), up = upOf(story), hidden = [a.people.length && many(a.people.length, 'name'), a.photos && many(a.photos, 'photo'), a.places.length && many(a.places.length, 'place'), a.theirWords && 'other people’s words'].filter(Boolean);
  const kind = (id, name, what, tip) => h('button.kind', { 'data-f': id, onclick: () => look(story, v, id) }, h('b', null, name), h('span', null, what), tip && h('small', null, tip));
  const note = h('p.note', { role: 'status', hidden: true });
  show(h('h2', { id: 'share-title' }, 'Share this story'), h('p.lead', null, `“${story.title}”, on my-space.ai, for anyone to see. You get a look at every card first.`),
    up && h('div.up', null, h('p', null, up.hidden ? 'It’s up, but hidden while a person looks at a report. ' : 'It’s up now: ', h('a', { href: up.url, target: '_blank', rel: 'noopener' }, up.url.replace('https://', ''))), h('button.btn.quiet', { 'data-f': 'down', onclick: async e => { e.target.disabled = true; if (await d.sharing('take-down', { story: story.id }).catch(() => false)) { await load(); again(); } else { e.target.disabled = false; say(note, 'Couldn’t reach my-space.ai. It’s still up.'); } } }, 'Take it down')), note,
    h('div.kinds', null, kind('cleaned', 'Cleaned of personal details', c.out ? `Names, places, exact dates and photos come out. ${many(c.out, 'thing')} in this one.` : 'Names, places, exact dates and photos come out. This one has none.', 'You can put any of it back'),
      kind('as-is', 'As it is', hidden.length ? `Every word stays. That shows ${list(hidden)}.` : 'Every word stays. No names or photos in it.')));
}
const WHAT = { person: 'a name', place: 'a place', company: 'a company', date: 'an exact date', contact: 'a way to reach someone', maybe: 'maybe a name', secret: 'private' };
function look(story, v, mode) {
  const dr = v[mode], film = d.db.films[story.id] === 'ready' && d.pictureUrl(`/api/me/films/${story.id}`); if (film) dr.film ??= mode === 'as-is'; // the words in a film can't be cleaned
  const redo = () => { D.dataset.keep = 1; look(story, v, mode); }, hd = heads(dr), on = dr.cards.filter(c => c.on);
  const words = (ps, at) => ps.map((p, i) => typeof p === 'string' ? p : p.kind === 'secret' ? h('span.gone', null, 'taken out') : h('button.mark', { 'data-f': `${at}-${i}`, 'data-on': String(p.on), 'aria-pressed': String(p.on), title: p.on ? `Was: ${p.was}` : `Take out ${WHAT[p.kind]}`, onclick: () => { p.on = !p.on; redo(); } }, p.on ? p.now || '(nothing)' : p.was));
  const card = (c, i) => {
    const at = 'c' + i, pic = h('span.thumb', { 'aria-hidden': 'true' }), shots = c.photos.filter(p => p.on);
    if (!c.words) { if (shots.length) pic.append(h('img', { src: d.pictureUrl(shots[0].src), alt: '' })); else { pic.append(drawing(c.look, dr.deep, dr.pop)); const f = !d.drawn() && d.db.looks.painted[c.look]; if (f) pic.append(h('img', { src: d.pictureUrl(f.src || f), alt: '' })); else d.find(c.look).then(p => p && pic.append(h('img', { src: d.pictureUrl(p.src), alt: '' }))).catch(() => {}); } }
    const field = c.words ? 'words' : 'text', edit = () => { const t = h('textarea', { value: read(c[field]), maxLength: 400, rows: 4, 'aria-label': `Words on card ${i + 1}` }); body.replaceChildren(t, h('div.row', null, h('button.btn', { onclick: () => { const s = t.value.trim(); if (s) c[field] = retype(dr, s); redo(); } }, 'Keep these words'), h('button.btn.quiet', { onclick: redo }, 'Cancel'))); t.focus(); };
    const whose = c.theirs && (c.words || c.quote) && !c.sure && h('p.ask', null, 'Are these your own words? ', h('button.link', { 'data-f': at + '-mine', onclick: () => { c.theirs = false; c.sure = true; if (c.quote) c.quote.on = true; c.on = true; redo(); } }, 'Yes, keep them'));
    const body = h('div.told', null, h('p.when', null, words(c.when, at + 'w')), c.text && h('p', null, words(c.text, at + 't')), c.words && h('p.saying', null, '“', words(c.words, at + 'b'), '”'),
      c.quote && (c.quote.on ? h('p.saying', null, '“', words(c.quote.line, at + 'q'), '” ', h('button.link', { 'data-f': at + '-q', onclick: () => { c.quote.on = false; redo(); } }, 'Leave the quote out')) : h('p.off', null, `Left out: “${read(c.quote.line)}” `, h('button.link', { 'data-f': at + '-q', onclick: () => { c.quote.on = true; redo(); } }, 'Put it back'))), whose,
      c.photos.length > 0 && h('p.off', null, shots.length ? `${many(shots.length, 'real photo')} on this card. ` : `${many(c.photos.length, 'real photo')} left out. `, h('button.link', { 'data-f': at + '-p', onclick: () => { const to = !shots.length; c.photos.forEach(p => { p.on = to; }); redo(); } }, shots.length ? 'Leave out' : 'Put back')),
      h('div.tools', null, h('button.link', { 'data-f': at + '-e', onclick: edit }, 'Change the words'), h('button.link', { 'data-f': at + '-x', onclick: () => { c.on = false; redo(); } }, 'Leave this card out')));
    return c.on ? h('li', null, pic, body) : h('li.out', null, h('p', null, `Card ${i + 1} is left out. `, h('button.link', { 'data-f': at + '-x', onclick: () => { c.on = true; redo(); } }, 'Put it back')), c.words && c.theirs && h('p.off', null, `“${read(c.words)}”`, whose));
  };
  const still = [hd.people.length && `the ${hd.people.length > 1 ? 'names' : 'name'} ${some(hd.people)}`, hd.photos && many(hd.photos, 'real photo'), hd.companies.length && some(hd.companies), hd.places.length && some(hd.places), hd.contact.length && some(hd.contact), hd.theirWords && `someone else’s words on ${many(hd.theirWords, 'card')}`].filter(Boolean);
  const note = h('p.note', { role: 'status', hidden: true });
  show(h('button.link.back', { 'data-f': 'back', onclick: () => choose(story, v) }, 'Back'), h('h2', { id: 'share-title' }, words(dr.title, 't')), h('p.lead', null, words(dr.when, 'w')),
    still.length > 0 && h('p.warn', null, mode === 'as-is' ? 'Everyone will see ' : 'Still in it: ', list(still), '. ', mode === 'as-is' && (hd.people.length || hd.photos || hd.theirWords) ? 'Is that OK with them?' : ''),
    hd.maybe.length > 0 && h('p.tip', null, `Check these, they may be names: ${some(hd.maybe)}.`), hd.secrets > 0 && h('p.tip', null, 'A password, an account number or a link to private mail came out. That one can’t go back in.'),
    h('p.tip', null, 'Tap anything underlined to swap it out or put it back.'), h('ol.cards', null, dr.cards.map(card)),
    dr.thanks && h('p.off', null, `${dr.thanks.on ? 'The last screen says' : 'Left out of the last screen'}: “${[dr.thanks.before, dr.thanks.name, dr.thanks.after].join('')}” `, h('button.link', { 'data-f': 'thanks', onclick: () => { dr.thanks.on = !dr.thanks.on; redo(); } }, dr.thanks.on ? 'Leave it out' : 'Put it back')),
    film && h('section.film', null, h('h3', null, 'Its film'), h('video', { src: film + '#t=.1', controls: true, playsInline: true, preload: 'metadata', 'aria-label': `${read(dr.title)}, the film` }),
      h('ul.switches', null, h('li', null, h('button', { role: 'switch', 'data-f': 'film', 'aria-checked': String(dr.film), onclick: () => { dr.film = !dr.film; redo(); } }, h('span', null, h('b', null, 'Send the film too'), h('small', null, mode === 'cleaned' ? 'The film isn’t cleaned. Watch it first for names and places.' : 'It plays on the story’s page, for anyone to see.')), h('i'))))),
    h('div.go', null, note, h('button.btn', { 'data-f': 'go', disabled: !on.length, onclick: () => handOver('story', { story: story.id }, async () => ({ type: 'my-space:story', ...await pack(dr), ...(film && dr.film ? { film: await filmFile(film) } : {}) }), note) }, 'See it on my-space.ai'), h('small', null, 'One more look there, then you press Post.')));
}

/* ---------- the public page ---------- */
/** What everyone sees on my-space.ai: stories that are up, and the likes switched on. Everything starts off. */
export async function page() { again = null; if (!D.open) show(h('h2', { id: 'share-title' }, 'Your public page'), h('p.lead', null, 'One moment…')); await load(); draw(); }
function draw() {
  const r = law(), live = state?.live, likes = state?.likes || {}, who = people(), note = h('p.note', { role: 'status', hidden: true }), redo = () => { D.dataset.keep = 1; draw(); };
  const shelves = r.likes().map(s => ({ title: s.title, items: s.entries.filter(e => likes[e.id]).map(e => ({ id: e.id, ...like(e, who) })) })).filter(s => s.items.length), n = shelves.reduce((a, s) => a + s.items.length, 0);
  const same = JSON.stringify(shelves.map(s => [s.title, s.items.map(i => [i.name, i.now])])) === JSON.stringify((live?.shelves || []).map(s => [s.title, s.items.map(i => [i.name, i.now])])), closed = r.closed();
  const flip = async e => { const on = !likes[e.id]; if (on) likes[e.id] = true; else delete likes[e.id]; redo(); const ok = await d.sharing('like', { id: e.id, on }).catch(() => false); if (!on) await load(); redo(); if (!ok) say(D.querySelector('.note'), on ? 'That didn’t save. Try again.' : 'It’s off here. my-space.ai couldn’t be reached, so it comes off there as soon as it can.'); };
  show(h('h2', { id: 'share-title' }, 'Your public page'), h('p.lead', null, live?.name ? ['Everyone can see ', h('a', { href: `https://my-space.ai/${live.name}`, target: '_blank', rel: 'noopener' }, `my-space.ai/${live.name}`), '. Only what you turn on goes there.'] : 'my-space.ai/your-name, for anyone to see. Only what you turn on goes there, and everything starts off. A name comes with CMEM Pro.'),
    state?.live === null && h('p.warn', null, 'my-space.ai can’t be reached right now, so this may not show what’s up.'),
    h('section', null, h('h3', null, 'Stories'), live?.stories.length ? h('ul.ups', null, live.stories.map(s => h('li', null, h('a', { href: s.url, target: '_blank', rel: 'noopener' }, s.title), s.hidden && ' (hidden after a report)', h('button.link', { onclick: async ev => { const own = d.db.stories.find(x => state.refs[x.id] === s.ref); ev.target.disabled = true; if (own && await d.sharing('take-down', { story: own.id }).catch(() => false)) { await load(); redo(); } else { ev.target.disabled = false; say(D.querySelector('.note'), own ? 'my-space.ai can’t be reached. It’s still up.' : 'Take this one down on my-space.ai, under Your stories.'); } } }, 'Take down')))) : h('p.off', null, 'None yet. Watch one, then press Share.')),
    r.likes().map(s => h('section', null, h('h3', null, s.title), h('ul.switches', null, s.entries.map(e => { const l = like(e, who); return h('li', null, h('button', { role: 'switch', 'data-f': 'l-' + e.id, 'aria-checked': String(!!likes[e.id]), onclick: () => flip(e) }, h('span', null, h('b', null, l.name), h('small', null, l.now)), h('i'))); })))),
    closed.length > 0 && h('p.tip', null, `${list(closed.map(c => c.title))} can’t go on the page, because ${closed.length > 1 ? 'those are' : 'that’s'} closed or locked on the Privacy tab.`),
    h('div.go', null, note, (n > 0 || live?.shelves.length > 0) && h('button.btn', { 'data-f': 'go', disabled: same || !n, onclick: () => handOver('page', { page: shelves.flatMap(s => s.items.map(i => ({ title: s.title, name: i.name, id: i.id }))) }, async () => ({ type: 'my-space:page', shelves: shelves.map(s => ({ title: s.title, items: s.items.map(({ name, now }) => ({ name, now })) })) }), note) }, same ? 'Your page is up to date' : `Put ${many(n, 'like')} on my page`), !same && n > 0 && h('small', null, 'One more look there first.')));
}
