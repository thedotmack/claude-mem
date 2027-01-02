import * as d from './data.mjs';
import { MARK, UNMARK, PEOPLE, parts, plain } from './core.mjs';
import { drawing, key } from './looks.mjs';
import { page as publicPage, share } from './share.mjs';
const { db } = d;
const $ = (s, r = document) => r.querySelector(s);
/* h('div.a', {props}, kids): builds elements, so saved text is never read as markup */
function h(tag, props, ...kids) {
  const [t, ...cls] = tag.split('.'), el = document.createElement(t || 'div');
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v;
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(9).filter(k => k != null && k !== false));
  return el;
}
const P = {
  book: '<path d="M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M9 7h6M2 6v12M22 6v12"/>',
  people: '<circle cx="9" cy="8" r="4"/><path d="M2 21c0-4 3-6.5 7-6.5s7 2.5 7 6.5M16 4.3a4 4 0 0 1 0 7.4M18.5 15c2.2.9 3.5 3 3.5 6"/>',
  heart: '<path d="M12 20.500S3.5 15.5 3.5 9.300A4.8 4.8 0 0 1 12 6.400a4.8 4.8 0 0 1 8.5 2.900c0 6.2-8.5 11.2-8.5 11.200z"/>',
  eyelock: '<path d="M12.5 17.9A11 11 0 0 1 2 11.5C4 7.5 7.7 5 12 5s8 2.5 10 6.5"/><circle cx="12" cy="11.5" r="2.8"/><rect x="15.5" y="17" width="7" height="5.5" rx="1.2"/><path d="M17 17v-1.3a2 2 0 0 1 4 0V17"/>',
  eye: '<path d="M2 12c2-4.3 5.7-7 10-7s8 2.7 10 7c-2 4.3-5.7 7-10 7s-8-2.7-10-7z"/><circle cx="12" cy="12" r="3"/>', shut: '<path d="M3 10c4.5 5 13.5 5 18 0M5 13.5 3.5 16M9.5 15.5 9 18.5M14.5 15.5l.5 3M19 13.5l1.5 2.5"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>', image: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="m4 18 5.5-5.5 3.5 3.5 3-3 4.5 4.5"/>', key: '<circle cx="8" cy="15.5" r="4.5"/><path d="m11.5 12.500 8-8M16.500 7.500l3 3"/>', brush: '<path d="M20 4 10.500 13.5M8 13c-2.500 0-3.5 2-3.500 4 0 1.500-1 2.500-2 3 4 1.500 8.500.5 8.500-3.500A3.4 3.4 0 0 0 8 13z"/>',
  lock: '<rect x="4.5" y="10.5" width="15" height="10.5" rx="2.5"/><path d="M8 10.5v-3a4 4 0 0 1 8 0v3"/>', unlock: '<rect x="4.5" y="10.5" width="15" height="10.5" rx="2.5"/><path d="M8 10.5V7a4 4 0 0 1 7.6-1.7"/>',
  star: '<path d="m12 3 2.7 5.7 6.3.8-4.6 4.3 1.2 6.200L12 17l-5.6 3 1.2-6.200L3 9.500l6.3-.8z"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>', plus: '<path d="M12 5v14M5 12h14"/>', pause: '<path d="M9 5v14M15 5v14"/>',
  play: '<path d="M8 5v14l11-7z"/>', left: '<path d="m15 5-7 7 7 7"/>', right: '<path d="m9 5 7 7-7 7"/>', down: '<path d="m5 9 7 7 7-7"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/>', camera: '<path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.5" r="3.5"/>',
};
const icon = n => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.innerHTML = P[n]; return s; };


const isMark = l => l.includes(MARK) || l.includes(UNMARK);
const toast = (() => { let t; return s => { const el = $('#toast'); el.textContent = s; el.classList.add('on'); clearTimeout(t); t = setTimeout(() => el.classList.remove('on'), 2600); }; })();
const saved = async (p, words) => { toast(words); if (await p === false) toast('That didn’t save. Try again in a moment.'); };
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : s;
const tick = n => `${n} ${n === 1 ? 'part' : 'parts'}`;

/* ---------- pictures ---------- */
const COLORS = [['#1b2a6b', '#ffc64a'], ['#4a1530', '#ff9d6c'], ['#0d3b3a', '#ffd97a'], ['#33205e', '#ff8fa3'], ['#123c22', '#f6c945'], ['#54210f', '#ffd15c']];
const colorsOf = s => COLORS[[...s].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % COLORS.length];
/* A saved painting, then a matching photo, then a drawing. The drawing is there first, so nothing jumps. */
function picture(look, deep, pop, { square, credit } = {}) {
  const box = h('span.look', null, drawing(look, deep, pop, square)), show = (src, done) => { const im = h('img', { src, alt: '', draggable: false, decoding: 'async', onload: () => { box.append(im); done?.(); } }); };
  const file = !d.drawn() && db.looks.painted[look];
  if (file) { box.dataset.kind = 'painted'; show(d.pictureUrl(file.src || file)); }
  else {
    // A photo they already have shows at once, also while a painting is on its way.
    const had = !d.drawn() && db.looks.found[look], put = p => show(d.pictureUrl(p.src), () => { const photo = p.link !== undefined; box.dataset.kind = photo ? 'photo' : 'painted'; credit?.replaceChildren(...(photo ? ['Photo by ', by(p)] : [])); });
    if (had) put(had);
    d.find(look).then(p => p && p !== had && put(p));
  }
  return box;
}
const by = p => h('a', { href: /^https:\/\//.test(p.link) ? p.link : null, target: '_blank', rel: 'noopener' }, p.by || 'Wikimedia Commons');
/* Tiles are buttons, so the photographers' names go under the section. */
const credits = looks => { if (d.drawn()) return null; const all = [...new Map(looks.filter(l => !db.looks.painted[l]).map(l => db.looks.found[l]).filter(Boolean).map(p => [p.by, p])).values()]; return all.length ? h('p.credits', null, 'Photos by ', all.map((p, i) => [i ? ', ' : '', by(p)])) : null; };
const lookOf = e => db.looks.words[e.id] || e.name;
const pola = (src, caption, alt = '', wide) => h('span.pola' + (wide ? '.wide' : ''), null, h('img', { src: d.pictureUrl(src), alt, draggable: false }), caption && h('span', null, caption));
const own = e => db.page.photos[e.id];
const entryPic = (e, square = true) => own(e) ? pola(own(e), e.name) : picture(lookOf(e), ...colorsOf(e.id), { square });

/* ---------- sections ---------- */
const TABS = [['stories', 'Stories', 'book'], ['people', 'People', 'people'], ['likes', 'Likes', 'heart'], ['privacy', 'Privacy', 'eyelock']];
const VIEWS = { stories, people, likes, privacy };
let current = '', filter = 'All', step = null;
$('.tabs').append(...TABS.map(([id, name, ic]) => h('a', { href: '#' + id }, icon(ic), name)));
function render() {
  const main = $('#main'), y = scrollY, x = $('.chips')?.scrollLeft, f = document.activeElement?.dataset?.f;
  document.body.classList.toggle('asking', step !== null);
  FIRST = FIRST_YEAR();
  main.replaceChildren(...(step === null ? [note(), ...VIEWS[current]()] : onboarding()).filter(Boolean));
  if (x) $('.chips').scrollLeft = x;
  scrollTo(0, y);
  if (f) main.querySelector(`[data-f="${CSS.escape(f)}"]`)?.focus({ preventScroll: true });
}
const note = () => {
  if (db.locked) return h('div.note', { role: 'status' }, 'Claude-Mem is locked with a token here, so this is an example. To open yours, add ?token= and your token to the address.');
  if (db.state === 'example') return h('div.note.start', null, h('p', null, h('b', null, 'This is an example.'), ` ${db.about} Changes aren’t saved.`, db.canStart && [' Yours goes in a folder on this computer. Starting it also hides passwords in everything Claude-Mem saves. Want memory across devices too? ', h('a', { href: 'https://cmem.ai/cloud-sync', target: '_blank', rel: 'noopener noreferrer' }, 'Learn about Cloud Sync'), '.']),
    db.canStart && h('button.btn', { 'data-f': 'start', onclick: async e => { e.target.disabled = true; try { await d.begin(); begin(); } catch { e.target.disabled = false; toast('That didn’t work. Try again in a moment.'); } } }, 'Start mine'));
  if (db.exposed) return h('p.note', { role: 'status' }, 'Password hiding is off in Claude-Mem’s settings. Turn it on before any old mail is read.');
  if (db.broken.length) return h('p.note', { role: 'status' }, `${db.broken.join(' and ')} can’t be read, so nothing is saved over ${db.broken.length > 1 ? 'them' : 'it'}. Ask Claude to fix it.`);
  if (db.painting?.error) return h('p.note', { role: 'status' }, 'Painting stopped. ', db.painting.error);
  if (db.painting && db.painting.done < db.painting.total) return h('p.note', { role: 'status' }, `Painting your pictures: ${db.painting.done} of ${db.painting.total}.`);
  const t = { away: 'Claude-Mem isn’t answering. What you see may be out of date.', failed: 'Your last change didn’t save. Reload the page to try again.' }[db.state]; return t && h('p.note', { role: 'status' }, t);
};
function route() {
  const id = location.hash.slice(1), next = VIEWS[id] ? id : 'stories';
  if (next === current) return;
  const first = !current; current = next; render(); scrollTo(0, 0);
  document.querySelectorAll('.tabs a').forEach(a => a.hash === '#' + next ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
  if (!first) $('#main').focus({ preventScroll: true });
}
addEventListener('hashchange', route);

function stories() {
  const mine = !db.example && h('div.row', { style: 'margin-top:24px' }, h('button.btn.quiet', { 'data-f': 'public', onclick: publicPage }, 'Your public page'));
  if (!db.stories.length) return [h('h1', null, 'Your stories'), h('div.empty.blank', null, h('p', null, 'No stories yet. Type ', h('b', null, '/me'), ' in Claude and ask it to find one. It only looks where you’ve opened an eye.'), h('a.btn', { href: '#privacy' }, icon('eye'), 'See what’s open')), mine];
  return [h('h1', null, 'Your stories'), h('p.lead', null, 'Polaroids are your real photos. Everything else is a picture that fits.'),
    h('div.covers', null, db.stories.map((s, i) => h('button.cover' + (i ? '' : '.first') + (db.page.seen[s.id] ? '.seen' : ''),
      { style: `--deep:${s.deep};--pop:${s.pop}`, 'data-f': 's-' + s.id, onclick: () => play(i), 'aria-label': `${s.title}, ${s.when}, ${s.cards.length} cards` },
      picture(s.cover, s.deep, s.pop), h('span.t', null, h('span.bars', null, s.cards.map(() => h('i'))), h('b', null, s.title), h('small', null, s.when))))), credits(db.stories.map(s => s.cover)),
    mine];
}

/* ---------- people ---------- */
const NOW = new Date().getFullYear(), FIRST_YEAR = () => Math.min(NOW - 10, ...d.entries().filter(e => e.section === PEOPLE).flatMap(e => span(e)?.[0] || []));
let FIRST = NOW - 20;
function span(e) {
  const m = e.span?.match(/(\d{4}) to (\d{4})/);
  if (m) return [+m[1], +m[2]];
  const ys = e.lines.filter(l => !isMark(l)).map(l => +l.match(/^\s*- [^:]*?((?:19|20)\d\d)/)?.[1]).filter(Boolean);
  if (/^now/.test(e.span)) return [NOW, NOW];
  return ys.length ? [Math.min(...ys), Math.max(...ys)] : null;
}
const yearsBar = e => { const s = span(e); return s && [h('span.years', { 'aria-hidden': 'true' }, Array.from({ length: NOW - FIRST + 1 }, (_, i) => h('i' + (FIRST + i >= s[0] && FIRST + i <= s[1] ? '.on' : '')))),
  h('span.yl', { style: `margin-left:${Math.min(72, (s[0] - FIRST) / (NOW - FIRST + 1) * 100)}%;margin-right:${s[0] === s[1] ? 0 : (NOW - s[1]) / (NOW - FIRST + 1) * 100}%${s[0] === NOW ? ';justify-content:flex-end' : ''}` }, s[0] === s[1] ? h('span', null, s[0] === NOW ? 'Now' : s[0]) : [h('span', null, s[0]), h('span', null, s[1])])]; };

const sentence = e => cap(e.section === PEOPLE ? e.who : e.now);
const person = e => h('div.person', null,
  h('button.open', { onclick: () => sheet(e.id), 'data-f': 'p-' + e.id }, h('span.pic', null, entryPic(e)),
    h('span.txt', null, h('b', null, e.name), h('span.who', null, sentence(e) || 'Tap to say who this is'), yearsBar(e))),
  h('button.star', { 'aria-pressed': String(e.important), 'data-f': 'star-' + e.id, 'aria-label': `${e.name} is important to me`, onclick: () => mark(e) }, icon('star')));
function mark(e) { const on = !e.important; saved(d.star(e, on), on ? `${e.name} comes first now` : `${e.name} moved back`); render(); }
function people() {
  const list = d.me().sections.find(s => s.title === PEOPLE)?.entries.filter(e => !db.page.hidden[e.id]) || [], top = list.filter(e => e.important), rest = list.filter(e => !e.important);
  return [h('h1', null, 'Your people'), h('p.lead', null, 'Star the ones who matter most, and fix anyone Claude got wrong.'),
    h('section.sec', null, h('h2', null, 'They come first'), top.length ? h('div.crew.top', null, top.map(person)) : h('div.empty', null, 'Nobody yet. Tap the ', icon('star'), ' on someone below.')),
    h('section.sec', null, h('h2', null, 'Across the years'), h('div.crew', null, rest.map(person), h('button.add', { onclick: addPerson, 'data-f': 'add' }, icon('plus'), 'Add someone'))), credits(list.filter(e => !own(e)).map(lookOf))];
}

/* ---------- likes ---------- */
const tagOf = e => /guess/i.test(e.now) ? 'A guess' : /long ago|last seen/i.test(e.now) ? 'Long ago' : /changed/i.test(e.now) ? 'Changed' : null;
const tidy = s => cap(s.replace(/^(a guess(, from |, )?|long ago(, untested)?|changed|may have changed)[.:,]?\s*/i, m => /from/.test(m) ? 'from ' : '')) || cap(s);
const tile = e => h('button.tile', { onclick: () => sheet(e.id), 'data-f': 't-' + e.id }, h('span.pic', null, entryPic(e), tagOf(e) && h('span.tag', null, tagOf(e)), e.important && h('span.pin', null, icon('star'), h('span.sr', null, 'Important'))),
  h('b', null, e.name), h('span.now', null, tidy(e.now)));
function likes() {
  const me = d.me(), secs = me.sections.filter(s => s.title !== PEOPLE && s.entries.length), every = secs.flatMap(s => s.entries);
  if (!every.length) return [h('h1', null, 'What you like'), h('div.empty.blank', null, h('p', null, 'Nothing here yet. Tell Claude one thing you love, like a food or a song, and it lands here.'))];
  const top = [...every.filter(e => e.important), ...me.top.map(n => every.find(e => e.name === n)).filter(e => e && !e.important)];
  if (filter !== 'All' && !secs.some(s => s.title === filter)) filter = 'All';
  const block = (t, es) => h('section.sec', null, h('h2', null, t), h('div.tiles', null, es.map(tile)));
  return [h('h1', null, 'What you like'), h('p.lead', null, 'And how it changed. Newer sits beside older, and nothing gets replaced.'),
    h('div.chips', { role: 'group', 'aria-label': 'Show' }, ['All', ...secs.map(s => s.title)].map(t => h('button.chip', { 'aria-pressed': String(filter === t), 'data-f': 'c-' + t, onclick: () => { filter = t; render(); } }, t))),
    ...(filter === 'All' ? [top.length && block('Top of mind', top), ...secs.map(s => block(s.title, s.entries.filter(e => !top.includes(e)))).filter(b => $('.tile', b))] : secs.filter(s => s.title === filter).map(s => block(s.title, s.entries))), credits(every.filter(e => !own(e)).map(lookOf))].filter(Boolean);
}

/* ---------- one person or one like ---------- */
const dlg = $('#sheet');
function openSheet(...kids) {
  dlg.replaceChildren(h('button.x', { 'aria-label': 'Close', onclick: () => dlg.close() }, icon('x')), h('div.sh', null, kids));
  if (!dlg.open) dlg.showModal(); dlg.scrollTop = 0;
}
[dlg].forEach(d => d.addEventListener('click', e => e.target === d && d.close()));
dlg.addEventListener('close', () => render());
function sighting(l) {
  let t = l.replace(/^\s*- /, ''), links = [];
  t = t.replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, (_, w, u) => { links.push([w, u]); return ''; }).replace(/\s+([,.])/g, '$1').replace(/,?\s*(and\s*)?[,.]?\s*$/, m => /\./.test(m) ? '.' : '').trim();
  const m = t.match(/^([^:"]*\b(?:19|20)\d\d[^:"]*):\s*(.*)$/), only = links.every(([w]) => /email/i.test(w));
  return h('li', null, m && h('span.d', null, m[1]), only || !links.length ? (m ? m[2] : t) : (m ? m[2] : '') || null, !only && links.length && !m ? t.replace(/\s*,\s*$/, '').replace(/ ,/g, ',') : null,
    links.length ? h('div', null, links.map(([w, u], i) => h('a', { href: u, target: '_blank', rel: 'noopener' }, only ? (links.length > 1 ? `Email ${i + 1}` : 'Open the email') : w))) : null);
}
const when = l => { const m = l.match(/^\s*- ([^:"]*\b(?:19|20)\d\d)/); return m ? Date.parse(m[1].replace(/ and .*?(?=,? \d{4})/, '')) || Date.parse(m[1].match(/\d{4}/)[0]) : Infinity; };

function sheet(id, fresh = true) {
  const e = d.entries().find(x => x.id === id); if (!e) return dlg.close();
  if (fresh) d.opened(id);
  const isP = e.section === PEOPLE, lines = e.lines.map((l, i) => [when(l), i, l]).sort((a, b) => b[0] - a[0] || b[1] - a[1]).map(x => x[2]);
  const said = (now, text, words) => { saved(d.say(e, text, now), words); sheet(id, false); };
  const ask = isP ? h('div.ask', null, h('p', null, e.known ? 'Changed since?' : 'Did Claude get this right?'),
      h('div.row', null, !e.known && e.who && h('button.btn', { onclick: () => said(null, `I said who they are: ${e.who.replace(/\.$/, '')}.`, 'Got it') }, 'Yes, that’s right'), h('button.btn.quiet', { onclick: () => fix(e, said) }, e.known ? 'Edit' : 'Fix it')))
    : h('div.ask', null, h('p', null, 'How is it today?'), h('div.row', null,
      h('button.btn', { onclick: () => said({ now: /^still true/i.test(e.now) ? e.now : ('still true. ' + cap(e.now.replace(/^(a guess|long ago, untested|long ago)[^.]*\.?\s*/i, ''))).trim() }, 'Still true. I said it.', 'Still true, noted') }, 'Still true'),
      h('button.btn.quiet', { onclick: () => said({ now: 'not anymore.' }, 'Not anymore. I said it.', 'Not anymore, noted') }, 'Not anymore'),
      h('button.btn.quiet', { onclick: () => fix(e, said) }, 'It’s different now')));
  openSheet(h('div.hero', null, h('div.pic', null, entryPic(e)), h('div', null, h('h2', { id: 'sheet-title' }, e.name), h('p', null, isP ? cap(e.who) || 'Who is this to you?' : cap(e.now)))),
    isP && yearsBar(e),
    h('div.row.acts', null, h('button.btn' + (e.important ? '' : '.quiet'), { 'aria-pressed': String(e.important), onclick: () => { mark(e); sheet(id, false); } }, icon('star'), e.important ? 'Important' : 'Mark important'), photoButton(e)),
    ask, db.stories.some(s => s.people?.includes(id)) && h('div.row.acts', null, db.stories.map((s, i) => s.people?.includes(id) && h('button.btn.quiet', { onclick: () => { dlg.close(); play(i); } }, icon('book'), s.title))),
    lines.length ? h('ul.line', null, lines.map(sighting)) : null);
}
function fix(e, said) {
  const isP = e.section === PEOPLE, name = h('input', { value: e.name, autocomplete: 'off', maxLength: 80 }), text = h('textarea', { rows: 3, value: isP ? e.who : '', maxLength: 400, placeholder: isP ? 'Friend, sister, the one who…' : 'I like it with…' });
  openSheet(h('h2', { id: 'sheet-title' }, isP ? `Who is ${e.name}?` : `${e.name}, today`),
    h('form', { onsubmit: ev => { ev.preventDefault(); const t = plain(text.value), n = plain(name.value) || e.name; if (!t) return text.focus();
      isP ? said({ now: (e.span ? e.span + '. ' : '') + t, name: n }, `I said who they are: ${t.replace(/\.$/, '')}.`, 'Got it') : said({ now: t }, `“${t}” I said it.`, 'Got it, today’s on top'); } },
      isP && h('label.field', null, 'Name', name), h('label.field', null, isP ? 'Who they are to you' : 'How it is now, in your words', text),
      h('div.row.acts', null, h('button.btn', null, 'Save'), h('button.btn.quiet', { type: 'button', onclick: () => sheet(e.id, false) }, 'Back'))));
  text.focus();
}
function addPerson() {
  const name = h('input', { required: true, autocomplete: 'off', maxLength: 80 }), who = h('textarea', { rows: 3, maxLength: 400, placeholder: 'Friend, sister, the one who…' });
  openSheet(h('h2', { id: 'sheet-title' }, 'Add someone'), h('form', { onsubmit: ev => { ev.preventDefault(); const n = plain(name.value); if (!n) return name.focus(); const r = d.add(n, plain(who.value)); saved(r.saved, `${n} is in`); sheet(r.id, false); } },
    h('label.field', null, 'Name', name), h('label.field', null, 'Who they are to you', who), h('div.row.acts', null, h('button.btn', null, 'Add'))));
  name.focus();
}
function photoButton(e) {
  const file = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: async () => {
    const f = file.files[0]; if (!f) return; toast('Adding the photo');
    try {
      const b = await createImageBitmap(f), k = Math.min(1, 1000 / Math.max(b.width, b.height)), c = h('canvas', { width: b.width * k, height: b.height * k });
      c.getContext('2d').drawImage(b, 0, 0, c.width, c.height);
      const ok = await d.photo(e.id, await new Promise(r => c.toBlob(r, 'image/jpeg', .86))); toast(ok ? 'Photo added' : 'That didn’t save. Try again in a moment.'); sheet(e.id, false);
    } catch { toast('That photo didn’t load. Try another one.'); }
  } });
  return [file, h('button.btn.quiet', { onclick: () => file.click() }, icon('camera'), own(e) ? 'Change photo' : 'Use my photo')];
}

/* ---------- privacy ---------- */
const ALL = () => parts(db.menu), idOf = n => key(n);
const stateOf = n => d.choices().parts[n] || 'not now';
const WORD = { yes: 'Claude can see', 'not now': 'Closed', never: 'Locked' };
const answer = (n, a) => d.choose({ parts: { [n]: a } });
function bigEye() {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 96 64'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('class', 'eye');
  s.innerHTML = '<g class="lashes"><path d="M14 38 7 46M31 47l-4 9M48 50v10M65 47l4 9M82 38l7 8"/></g><path class="lid" d="M6 32c22 24 62 24 84 0"/><g class="ball"><path class="white" d="M4 32C24 2 72 2 92 32 72 62 24 62 4 32z"/><g class="iris"><circle cx="48" cy="32" r="17"/><circle class="pupil" cx="48" cy="32" r="8"/><circle class="glint" cx="54" cy="26" r="4"/></g></g>';
  return s;
}
function bigLock() {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 64 64'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('class', 'padlock');
  s.innerHTML = '<path class="hoop" d="M20 30V20a12 12 0 0 1 24 0v10"/><rect class="body" x="11" y="28" width="42" height="31" rx="8"/><path class="hole" d="M32 40v8"/>';
  return s;
}
const setTile = t => {
  const n = t.dataset.part, a = stateOf(n), [see, lock] = t.children; if (t.dataset.s === a) return;
  t.dataset.s = a; see.querySelector('.state').textContent = WORD[a];
  see.setAttribute('aria-pressed', String(a === 'yes')); see.setAttribute('aria-disabled', String(a === 'never')); see.setAttribute('aria-label', a === 'never' ? `${n} is locked` : `Let Claude see ${n}`);
  lock.setAttribute('aria-pressed', String(a === 'never')); lock.setAttribute('aria-label', a === 'never' ? `Unlock ${n}` : `Lock ${n}`); lock.replaceChildren(icon(a === 'never' ? 'lock' : 'unlock'));
};
const part = ({ name: n, what }) => {
  const t = h('div.vault', { 'data-part': n },
    h('button.see', { 'data-f': 'e-' + idOf(n), onclick: () => {
      const a = stateOf(n);
      if (a === 'never') { t.classList.remove('nudge'); void t.offsetWidth; t.classList.add('nudge'); return toast('Locked. Tap the small lock to undo it.'); }
      saved(answer(n, a === 'yes' ? 'not now' : 'yes'), a === 'yes' ? `Closed: ${n}` : `Claude can see ${n}`); syncEyes(); } },
      h('span.stagey', null, bigEye(), bigLock()), h('b', null, n), what && h('span.what', null, what), h('span.state')),
    h('button.lock', { 'data-f': 'k-' + idOf(n), onclick: () => { const on = stateOf(n) !== 'never'; saved(answer(n, on ? 'never' : 'not now'), on ? `Locked: ${n}` : `Unlocked: ${n}`); syncEyes(); } }));
  setTile(t); return t;
};
const tally = () => { const c = { yes: 0, never: 0, all: 0 }; ALL().forEach(p => { c.all++; const a = stateOf(p.name); if (a in c) c[a]++; }); return c; };
function syncEyes() {
  document.querySelectorAll('.vault').forEach(setTile);
  const c = tally(), top = $('.watch'); if (!top) return;
  top.dataset.s = c.yes ? 'yes' : 'not now';
  $('h2', top).textContent = c.yes ? `Claude can see ${c.yes} of ${c.all}` : 'Claude can’t see any of it yet';
  $('p', top).textContent = c.never ? `${c.never} locked. The rest stay closed until you open them.` : c.yes ? 'The rest stay closed until you open them.' : 'Tap an eye to open it.';
}
const switches = (list, on, tap, one) => h('div.picks', one ? { role: 'radiogroup' } : null, list.map(p => h('button.pick', one ? { role: 'radio', 'aria-checked': String(on(p)), 'data-f': 'x-' + idOf(p.name), onclick: () => tap(p) } : { 'aria-pressed': String(on(p)), 'data-f': 'x-' + idOf(p.name), onclick: () => tap(p) },
  h('span.dot', null, icon('check')), h('span', null, h('b', null, p.name), h('small', null, p.what)))));
/* What a paid cmem.ai plan paints is offered only to somebody who has one, or who chose it already. */
const pictureChoices = chose => db.menu.pictures.filter(p => p.id !== 'cmem' || typeof db.can.cmem === 'number' || chose === 'cmem');
const planNote = id => id !== 'cmem' ? null : h('p.lead', null, typeof db.can.cmem !== 'number' ? 'Claude-Mem isn’t painting for this account, so matching photos fill in.' : db.can.cmem ? `${db.can.cmem} left this month.` : 'This month’s pictures are used up. Matching photos fill in until the next one.');
const NEEDS = { chatgpt: 'Sign in to Codex with your ChatGPT account first.', key: 'Add an image key to Claude-Mem’s settings first.' };
/* Painting spends the owner's own plan or money, so it says how many and waits for the press. */
const painter = id => { if (!NEEDS[id]) return null; const n = db.missing, busy = db.painting && !db.painting.error && db.painting.done < db.painting.total;
  if (!db.can[id]) return h('p.lead', null, NEEDS[id]);
  return n && !busy ? h('div.row', { style: 'margin-top:14px' }, h('button.btn', { 'data-f': 'paint', onclick: async () => { if (!await d.paint()) toast('That didn’t start. Try again in a moment.'); } }, icon('brush'), id === 'key' ? `Paint ${n} on my key` : `Paint ${n} on my plan`)) : null; };
function privacy() {
  queueMicrotask(syncEyes); const c = d.choices();
  return [h('h1', null, 'What Claude can see'),
    h('div.watch', { role: 'status' }, bigEye(), h('div', null, h('h2'), h('p'))),
    h('ul.key', null, h('li', null, icon('eye'), 'Open: Claude may look'), h('li', null, icon('shut'), 'Closed: not for now'), h('li', null, icon('lock'), 'Locked: Claude won’t look or ask')),
    h('div.row', { style: 'margin-top:16px' }, h('button.btn.quiet', { 'data-f': 'again', onclick: () => begin() }, 'Answer all at once')),
    ...db.menu.groups.map(g => h('section.sec', null, h('h2', null, g.title), g.note && h('p.lead', { style: 'margin:-6px 0 14px' }, g.note), h('div.vaults', null, g.parts.map(part)))),
    h('section.sec', null, h('h2', null, 'Where Claude can look'), switches(db.menu.places, p => c.places[p.name] === 'yes', p => { saved(d.choose({ places: { [p.name]: c.places[p.name] === 'yes' ? 'not now' : 'yes' } }), c.places[p.name] === 'yes' ? `Closed: ${p.name}` : `Claude can look in ${p.name}`); render(); })),
    h('section.sec', null, h('h2', null, 'How your stories look'), switches(pictureChoices(c.pictures), p => (c.pictures || 'shapes') === p.id, p => { saved(d.choose({ pictures: p.id }), p.name); render(); }, true), planNote(c.pictures), painter(c.pictures)),
    h('p.lead.sec', null, 'These are rules Claude follows. They’re written in choices.md, beside me.md in your folder. ', h('a', { href: 'https://cmem.ai/cloud-sync', target: '_blank', rel: 'noopener noreferrer' }, 'Cloud Sync'), ' is optional if you want memory across devices.')];
}

/* ---------- the first questions, answered in bulk ---------- */
let draft = null;
const stepNames = ['What can Claude look at?', 'The private side', 'Where can Claude look?', 'How should your stories look?'];
function begin() {
  const c = d.choices(), was = Object.fromEntries(ALL().map(p => [p.name, c.parts[p.name] || 'not now']));
  draft = { parts: was, places: Object.fromEntries(db.menu.places.map(p => [p.name, c.places[p.name] || 'not now'])), pictures: c.pictures };
  step = 0; render(); scrollTo(0, 0); $('#main').focus({ preventScroll: true });
}
const move = n => { step = n; render(); scrollTo(0, 0); $('#main').focus({ preventScroll: true }); };
const inBulk = () => db.menu.groups.filter(g => g.bulk), priv = () => db.menu.groups.filter(g => !g.bulk).flatMap(g => g.parts);
const opened = list => list.filter(p => draft.parts[p.name] === 'yes').length;
const chip = p => h('button.peek', { 'aria-pressed': String(draft.parts[p.name] === 'yes'), 'data-s': draft.parts[p.name], 'data-f': 'q-' + idOf(p.name), 'aria-label': p.name + (draft.parts[p.name] === 'never' ? ', locked' : ''), onclick: () => { draft.parts[p.name] = draft.parts[p.name] === 'yes' ? 'not now' : 'yes'; render(); } },
  icon({ yes: 'eye', never: 'lock' }[draft.parts[p.name]] || 'shut'), p.short || p.name);
const foot = (label, go, extra) => h('div.foot', null, h('div', null, step ? h('button.btn.quiet', { onclick: () => move(step - 1) }, 'Back') : h('button.btn.quiet', { onclick: () => { step = draft = null; render(); toast('Everything stays closed for now'); } }, 'Later'), extra, h('button.btn.go', { 'data-f': 'go', onclick: go }, label)));
function onboarding() {
  if (step === 4) return finished();
  const top = [h('p.steps', null, h('span.sr', null, `Question ${step + 1} of 4`), stepNames.map((_, i) => h('i' + (i <= step ? '.on' : ''), { 'aria-hidden': 'true' }))), h('h1', null, stepNames[step])];
  if (step === 0) {
    const [day, deep] = inBulk(), set = gs => { for (const g of inBulk()) for (const p of g.parts) if (draft.parts[p.name] !== 'never' || gs.includes(g)) draft.parts[p.name] = gs.includes(g) ? 'yes' : 'not now'; render(); };
    const is = gs => inBulk().every(g => g.parts.every(p => (draft.parts[p.name] === 'yes') === gs.includes(g)));
    const big = (t, s, gs) => h('button.big', { 'aria-pressed': String(is(gs)), 'data-s': gs.length ? 'yes' : 'not now', 'data-f': 'b-' + gs.length, onclick: () => set(gs) }, bigEye(), h('span', null, h('b', null, t), h('small', null, s)));
    const n = opened(inBulk().flatMap(g => g.parts));
    return [...top, h('p.lead', null, 'Nothing has been read yet. Pick one, then tap anything you’d rather keep closed.'),
      h('div.bigs', null, big('The everyday stuff', 'Food, music, trips, friends and more.', [day]), big('Everyday, plus my patterns', 'Also when you’re up, and who you drifted from.', [day, deep]), big('Nothing for now', 'Claude only knows what you tell it.', [])),
      ...inBulk().map(g => h('section.sec', null, h('h2', null, g.title), h('div.peeks', null, g.parts.map(chip)))),
      foot(n ? `Open ${n}, next` : 'Keep closed, next', () => move(1))];
  }
  if (step === 1) {
    const list = priv(), n = opened(list), locked = list.every(p => draft.parts[p.name] !== 'not now');
    return [...top, h('p.lead', null, 'All closed. Tap only the ones you want to open.'), h('div.peeks.sec', null, list.map(chip)),
      h('div.lockall', null, h('button.btn.quiet', { 'data-f': 'lockall', onclick: () => { list.forEach(p => { const a = draft.parts[p.name]; if (a !== 'yes') draft.parts[p.name] = locked ? 'not now' : 'never'; }); render(); } }, icon(locked ? 'unlock' : 'lock'), locked ? 'Unlock them' : n ? 'Lock the rest' : 'Lock them all'), h('p', null, locked ? 'Claude won’t look, and won’t ask again.' : 'Locked means Claude won’t look, and won’t ask again.')),
      foot(n ? `Open ${n}, next` : 'Next', () => move(2))];
  }
  if (step === 2) {
    const n = db.menu.places.filter(p => draft.places[p.name] === 'yes').length, every = n === db.menu.places.length;
    return [...top, h('p.lead', null, 'Pick any. With none, Claude goes by what you tell it.'), h('div.row', { style: 'margin-top:18px' }, h('button.btn.quiet', { 'data-f': 'every', onclick: () => { db.menu.places.forEach(p => { draft.places[p.name] = every ? 'not now' : 'yes'; }); render(); } }, every ? 'None of them' : 'All of them')),
      switches(db.menu.places, p => draft.places[p.name] === 'yes', p => { draft.places[p.name] = draft.places[p.name] === 'yes' ? 'not now' : 'yes'; render(); }), foot(n ? 'Next' : 'Only what I tell it', () => move(3))];
  }
  const picked = draft.pictures || (typeof db.can.cmem === 'number' ? 'cmem' : 'photos'); // until they pick: what their plan paints, or free photos
  return [...top, h('p.lead', null, 'Your real photos always come first. This is for the rest.'), switches(pictureChoices(picked), p => picked === p.id, p => { draft.pictures = p.id; render(); }, true),
    foot('Done', async () => { const p = d.choose({ ...draft, pictures: picked }); move(4); if (await p === false) toast('That didn’t save. Try again in a moment.'); })];
}
function finished() {
  const n = opened(ALL()), l = ALL().filter(p => draft.parts[p.name] === 'never').length;
  return [h('div.fini', { 'data-s': n ? 'yes' : 'not now' }, bigEye(), h('h1', null, n ? `Claude can see ${n} of ${ALL().length}` : 'Everything is closed'),
    h('p.lead', null, l ? `${l} locked. ` : '', n ? 'The rest stay closed. Change any of it on the Privacy tab.' : 'Open an eye any time on the Privacy tab.'),
    h('p.lead', null, 'Next, type ', h('b', null, '/me'), ' in Claude and say what you want back first: a person, a song, a year.'),
    h('div.row', null, h('button.btn', { 'data-f': 'done', onclick: () => { step = draft = null; render(); scrollTo(0, 0); } }, 'Show me my page')))];
}

/* ---------- story viewer ---------- */
const V = $('#viewer'), calm = matchMedia('(prefers-reduced-motion:reduce)');
let si = 0, ci = 0, paused = false, timer = 0, left = 0, started = 0;
function play(i) { si = i; ci = 0; paused = calm.matches; if (!V.open) V.showModal(); card(); d.seen(db.stories[i].id); }
V.addEventListener('close', () => { clearTimeout(timer); V.replaceChildren(); render(); $(`[data-f="s-${db.stories[si].id}"]`)?.focus({ preventScroll: true }); });
const readTime = c => Math.min(11000, Math.max(6000, 3200 + 62 * ((c.text || '') + (c.quote || '') + (c.words || '')).length));
function run(ms) { clearTimeout(timer); left = ms; started = Date.now(); if (!paused) timer = setTimeout(() => go(1), ms); }
function setPaused(p) {
  if (ci >= db.stories[si].cards.length || p === paused) return;
  paused = p; V.classList.toggle('paused', p);
  if (p) { clearTimeout(timer); left -= Date.now() - started; } else run(Math.max(left, 800));
  const b = $('.pp', V); if (b) { b.replaceChildren(icon(p ? 'play' : 'pause')); b.setAttribute('aria-label', p ? 'Play' : 'Pause'); }
}
function go(d) {
  const n = db.stories[si].cards.length;
  if (ci + d < 0) { if (si) { play(si - 1); } return; }
  if (ci + d > n) return si + 1 < db.stories.length ? play(si + 1) : V.close();
  ci += d; card();
}
const web = u => /^https:\/\//.test(u || '') ? u : null;
const link = c => web(c.link) && h('a', { href: c.link, target: '_blank', rel: 'noopener', onclick: () => setPaused(true) }, icon('mail'), 'Open the email');
const quote = q => h('p.q' + (q.length > 70 ? '.long' : ''), null, '“', q.slice(0, q.lastIndexOf(' ') + 1), h('span', { style: 'white-space:nowrap' }, q.slice(q.lastIndexOf(' ') + 1), '”'));
function card() {
  const s = db.stories[si], n = s.cards.length, c = s.cards[ci], end = ci === n, keep = V.contains(document.activeElement) && document.activeElement.dataset.v;
  V.classList.toggle('paused', paused); V.style.setProperty('--deep', s.deep); V.style.setProperty('--pop', s.pop); V.setAttribute('aria-label', s.title);
  const ms = end ? 0 : readTime(c), credit = h('p.credit');
  const stage = h('div.stage' + (c?.words ? '.flat' : ''), { style: `--t:${ms}ms` });
  stage.append(h('div.bars', { 'aria-hidden': 'true' }, s.cards.map((_, i) => h('i' + (i < ci ? '.done' : i === ci ? '.now' : ''), null, h('u')))),
    h('div.topline', null, h('span', null, end ? '' : c.photos ? 'Real photo' : ''),
      !end && h('button.ib.pp', { 'data-v': 'pp', 'aria-label': paused ? 'Play' : 'Pause', onclick: () => setPaused(!paused) }, icon(paused ? 'play' : 'pause')), h('button.ib', { 'data-v': 'x', 'aria-label': 'Close', onclick: () => V.close() }, icon('x'))));
  if (end) stage.append(finale(s));
  else {
    if (c.look) stage.append(h('div.art.in', null, picture(c.look, s.deep, s.pop, { credit })), h('div.shade'), credit);
    if (c.photos) stage.append(h('div.shots.in' + (c.photos.length > 1 ? '.two' : ''), null, c.photos.map(p => pola(p.src, p.cap, p.alt, p.wide))));
    stage.append(h('div.words.in', { 'aria-live': 'polite' }, c.words ? [h('p.w', null, c.when), quote(c.words)] : [h('p.w', null, c.when), c.text && h('p.s', null, c.text), c.quote && quote(c.quote)], link(c), !ci && filmButton(s), !ci && ownFilmButton(s)));
    const hold = b => { let t0 = 0, was = false; b.addEventListener('pointerdown', () => { t0 = Date.now(); was = paused; setPaused(true); }); b.addEventListener('pointercancel', () => setPaused(was)); b.addEventListener('click', e => { const long = e.detail && Date.now() - t0 > 350; if (e.detail) { paused = !was; paused = was; V.classList.toggle('paused', was); } if (long) { if (!was) { paused = true; setPaused(false); } } else go(b.classList.contains('n') ? 1 : -1); }); return b; };
    stage.append(hold(h('button.tap', { 'data-v': 'b', 'aria-label': 'Previous card' })), hold(h('button.tap.n', { 'data-v': 'n', 'aria-label': 'Next card' })));
    if (s.cards[ci + 1]?.look) d.find(s.cards[ci + 1].look).then(p => { if (p) new Image().src = d.pictureUrl(p.src); });
  }
  V.replaceChildren(stage, h('button.side.p', { 'data-v': 'sp', 'aria-label': 'Previous card', hidden: !si && !ci, onclick: () => go(-1) }, icon('left')), h('button.side.n', { 'data-v': 'sn', 'aria-label': 'Next card', onclick: () => go(1) }, icon('right')));
  (keep && V.querySelector(`[data-v="${keep}"]`) || $('.pp', V) || $('[data-v=x]', V))?.focus({ preventScroll: true });
  if (end) clearTimeout(timer); else run(ms);
}
/* The film behind a story, in YouTube's own player. This page calls nobody by itself, so it loads only when somebody presses play. */
const filmButton = s => s.film === true && h('button.btn.film', { 'data-v': 'film', onclick: () => film(s) }, icon('play'), 'Watch the film');
async function film(s) {
  const was = paused, story = si, back = () => { removeEventListener('message', heard); paused = was; card(); };
  const host = 'https://www.youtube-nocookie.com', tell = message => $('iframe', V)?.contentWindow.postMessage(JSON.stringify({ id: 1, channel: 'widget', ...message }), host);
  // Captions start off.
  const heard = e => { if (e.origin === host && /"playerState":1\b/.test(e.data)) { removeEventListener('message', heard); tell({ event: 'command', func: 'unloadModule', args: ['captions'] }); } };
  clearTimeout(timer); paused = true;
  const { youtube } = await fetch('/personal-ai/film.json').then(r => r.json()).catch(() => ({}));
  if (!V.open || si !== story) return;
  const ok = /^[\w-]{11}$/.test(youtube || '') && navigator.onLine;
  const page = { href: 'https://cmem.ai/me', target: '_blank', rel: 'noopener' };
  V.replaceChildren(h('div.stage.screen', null, ok
    ? h('div', null, h('iframe', { src: `${host}/embed/${youtube}?autoplay=1&rel=0&playsinline=1&enablejsapi=1`, title: 'Tomorrow, I Promise, the film', allow: 'autoplay; encrypted-media; fullscreen; picture-in-picture', allowFullscreen: true, referrerPolicy: 'strict-origin-when-cross-origin' }), h('p', null, h('a', page, 'Watch it on cmem.ai instead')))
    : h('div.lost', null, h('p', null, 'The film didn’t load. It needs a connection.'), h('a.btn', page, 'Watch it on cmem.ai')),
  h('button.ib', { 'data-v': 'x', 'aria-label': 'Back to the story', onclick: back }, icon('x'))));
  if (ok) { addEventListener('message', heard); $('iframe', V).onload = () => tell({ event: 'listening' }); }
  $('[data-v=x]', V).focus({ preventScroll: true });
}
/* A story as a film of its own: a video in the folder, drawn by the owner's Claude. It starts when somebody presses play. */
const ownFilmButton = s => db.films[s.id] === 'ready' && h('button.btn.film', { 'data-v': 'own-film', onclick: () => ownFilm(s) }, icon('play'), 'Watch it as a film');
function ownFilm(s) {
  const was = paused, src = d.pictureUrl(`/api/me/films/${s.id}`), page = h('a', { target: '_blank', rel: 'noopener', hidden: true });
  clearTimeout(timer); paused = true;
  const lost = () => screen.replaceChildren(h('div.lost', null, h('p', null, 'The film didn’t play. Ask Claude to make it again.')));
  const screen = h('div', null, h('video', { src, controls: true, autoplay: true, playsInline: true, 'aria-label': `${s.title}, the film`, onerror: lost }));
  V.replaceChildren(h('div.stage.screen.tall', null, screen, h('div.with', null, page, h('a', { href: src, download: `${s.title.replace(/[^\p{L}\p{N} ’'-]/gu, '')}.mp4` }, 'Save video')),
    h('button.ib', { 'data-v': 'x', 'aria-label': 'Back to the story', onclick: () => { paused = was; card(); } }, icon('x'))));
  d.myPage().then(at => { if (at) { page.href = `https://${at}`; page.textContent = at; page.hidden = false; } });
  $('[data-v=x]', V).focus({ preventScroll: true });
}
function finale(s) {
  const nx = db.stories[(si + 1) % db.stories.length], cast = d.entries().filter(e => s.people?.includes(e.id)), old = db.page.notes[s.id] || '';
  const area = h('textarea', { value: old, maxLength: 1000, 'aria-label': 'What to fix' });
  const form = h('div', { hidden: !old }, h('label', null, 'What should change?', area), h('button.btn', { style: 'margin-top:10px', onclick: () => saved(d.note(s.id, area.value.trim()), 'Noted for the next version') }, 'Save the note'));
  return h('div.fin', null, h('h2', null, s.title), s.thanks && h('p.thanks', null, s.thanks.before, web(s.thanks.link) ? h('a', { href: s.thanks.link, target: '_blank', rel: 'noopener' }, s.thanks.name) : s.thanks.name, s.thanks.after), cast.length ? h('div.cast', null, cast.map(e => h('button', { onclick: () => { V.close(); location.hash = 'people'; route(); sheet(e.id); } }, own(e) ? h('img', { src: d.pictureUrl(own(e)), alt: '' }) : picture(lookOf(e), ...colorsOf(e.id), { square: true }), e.name))) : null,
    h('div.row', null, h('button.btn', { onclick: () => { ci = 0; card(); } }, 'Watch again'), ownFilmButton(s), !db.example && h('button.btn', { onclick: () => share(s) }, 'Share'), h('button.btn', { style: 'background:#ffffff24;color:#fff', onclick: () => { form.hidden = !form.hidden; if (!form.hidden) area.focus(); } }, 'Fix something')), db.films[s.id] === 'making' && h('p.thanks', { role: 'status' }, 'Claude is making a film of this one.'), form,
    db.stories.length > 1 && h('button.next', { style: `--nd:${nx.deep};--np:${nx.pop}`, onclick: () => play((si + 1) % db.stories.length) }, picture(nx.cover, nx.deep, nx.pop), h('span', null, h('small', null, 'Next story'), h('b', null, nx.title))));
}
V.addEventListener('keydown', e => {
  if (e.target.closest('textarea') || $('.screen', V)) return;
  if (e.key === 'ArrowRight') { e.preventDefault(); go(1); } else if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
  else if (e.key === ' ' && !e.target.closest('.tap,.fin,.side,a,[data-v=x],.pp')) { e.preventDefault(); setPaused(!paused); }
});
document.addEventListener('visibilitychange', () => document.hidden && V.open && !$('.screen', V) && setPaused(true));


let queued = 0, films = {};
d.onChange(() => {
  for (const s of db.stories) if (films[s.id] !== 'ready' && db.films[s.id] === 'ready') toast(`The film of “${s.title}” is ready.`);
  films = db.films;
  if (V.open || dlg.open || queued) return;
  queued = requestAnimationFrame(() => { queued = 0; render(); });
});
await d.open(); films = db.films;
if ((!d.answered() && !db.example) || new URLSearchParams(location.search).has('ask')) { current = ''; route(); begin(); } else route();
