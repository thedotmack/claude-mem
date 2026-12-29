// The rules for me.md and choices.md, shared by the page, the skill and the tests.
// Every edit changes only the lines it needs, so anything written by hand stays as it was.

export const PEOPLE = 'People across the years';
export const MARK = 'I marked this important.', UNMARK = 'I took the important mark off.';
const ID = /\s*<!-- id: ([a-z0-9-]+) -->/;
const ENTRY = /^- \*\*(.+?):?\*\*:?\s*(.*)$/;
const TOP = /^<!-- top of mind: (start|end)/;

// A short number for words that have no letters an id can hold, like 音楽. The same words always give the same one.
const hash = s => { let n = 0x811c9dc5; for (const c of s) n = Math.imul(n ^ c.codePointAt(0), 0x01000193) >>> 0; return n.toString(36); };
/** An id from a name. A name with no a to z in it gets its hash, so two of them never share an id. */
export const slug = s => {
  const words = s.toLowerCase().normalize('NFKD').replace(/['’]/g, ''), id = words.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  if (!words.trim()) return 'entry';
  return /[a-z]/.test(id) || (id && !/\p{L}/u.test(words)) ? id : `${id || 'entry'}-${hash(words.replace(/\s+/g, ' ').trim())}`;
};
// What HTML would read as a tag. An address in angle brackets isn't one, and neither is "<3".
const TAG = /<!--|-->|<(?![^\s<>/]+@[^\s<>/]+>|https?:\/\/[^\s<>"']+>)[/!?]?[a-z][^<>]*>/gi;
/** One line with no tags and no comment marks. Every other < and > stays. */
export const plain = s => { let out = String(s), was; do { was = out; out = out.replace(TAG, ''); } while (out !== was); return out.replace(/\s+/g, ' ').trim(); };
const plainName = s => plain(plain(s).replace(/\*{2,}/g, ''));
export const longDate = (d = new Date()) => d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
export const shortDate = (d = new Date()) => d.toLocaleDateString('en-CA');

// Rows keep the line end they came with. `cr` goes on the end of a new row, so a Windows file stays one.
const crOf = text => /\r\n/.test(text) ? '\r' : '';
const HEADING = /^#{1,6}(\s|$)/;

/* ---------- me.md ---------- */
/** Which rows are the top of mind block. A start with no end hides nothing. */
function topRows(rows) {
  const inTop = new Set(); let start = -1;
  rows.forEach((row, i) => {
    const mark = row.match(TOP)?.[1];
    if (mark === 'start') start = i;
    else if (mark === 'end' && start >= 0) { for (let n = start; n <= i; n++) inTop.add(n); start = -1; }
  });
  return inTop;
}
/** Gives every entry its own id: written ones first, then the rest from the name, numbered in the order of the file. */
function giveIds(entries) {
  const taken = new Set(), free = (base, n = 1) => { const id = n > 1 ? `${base}-${n}` : base; return taken.has(id) ? free(base, n + 1) : id; };
  const again = entries.filter(e => { if (!e.id || taken.has(e.id)) return true; taken.add(e.id); return false; });
  for (const e of again) taken.add(e.id = free(e.id || slug(e.name)));
}
/** { top: [names], sections: [{ title, entries: [{ id, name, now, lines, important, at, end }] }] }. `at` and `end` are line numbers. */
export function readMe(text) {
  const rows = text.split(/\r?\n/), inTop = topRows(rows), top = [], sections = [];
  let section = null, entry = null;
  rows.forEach((row, i) => {
    if (inTop.has(i)) { const m = row.match(ENTRY); if (m) top.push(m[1]); return; }
    if (row.match(TOP)) return;
    if (HEADING.test(row)) entry = null; // of any size, so nothing under it is read as the entry above
    if (row.startsWith('## ')) { section = { title: row.slice(3).trim(), entries: [], at: i, end: i }; sections.push(section); return; }
    if (!section) return;
    const m = row.replace(ID, '').match(ENTRY);
    if (m) { entry = { id: row.match(ID)?.[1], name: m[1], now: m[2].trim(), lines: [], section: section.title, at: i, end: i }; section.entries.push(entry); section.end = i; }
    else if (entry && row.trim()) { entry.lines.push(row); entry.end = section.end = i; }
  });
  const entries = sections.flatMap(s => s.entries); giveIds(entries);
  for (const e of entries) e.important = !!e.lines.filter(l => l.includes(MARK) || l.includes(UNMARK)).at(-1)?.includes(MARK);
  return { top, sections };
}
const change = (text, id, fn) => {
  const e = readMe(text).sections.flatMap(s => s.entries).find(x => x.id === id), cr = crOf(text);
  if (!e) return text;
  const lend = cr && !text.endsWith('\n'), rows = (lend ? text + cr : text).split('\n'); // the last row has no line end of its own
  fn(rows, e, cr);
  const out = rows.join('\n'); return lend ? out.replace(/\r$/, '') : out;
};
const first = (name, now, id) => `- **${plainName(name) || id}:** ${plain(now)} <!-- id: ${id} -->`;
/** Adds one dated line under an entry. Nothing older is touched. */
export const addLine = (text, id, words, date = new Date()) => change(text, id, (rows, e, cr) => rows.splice(e.end + 1, 0, `  - ${longDate(date)}: ${plain(words)}${cr}`));
/** Changes what an entry says today. Pair it with addLine, so the change has a date. */
export const setNow = (text, id, { now, name } = {}) => change(text, id, (rows, e, cr) => { rows[e.at] = first(name ?? e.name, now ?? e.now, e.id) + cr; });
export const setImportant = (text, id, on, date) => addLine(text, id, on ? MARK : UNMARK, date);
/** Adds an entry after the last one of its section, above any smaller heading, so it isn't filed under that. */
export function addEntry(text, title, { name, now = '' }) {
  const me = readMe(text), ids = new Set(me.sections.flatMap(s => s.entries).map(e => e.id)), base = slug(plainName(name)), cr = crOf(text);
  let id = base; for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
  const rows = (text.replace(/\s*$/, '') + cr).split('\n'), s = me.sections.find(x => x.title === title), row = first(name, now, id) + cr;
  if (!s) rows.push(cr, `## ${title}${cr}`, cr, row);
  else {
    const under = rows.findIndex((r, i) => i > s.at && HEADING.test(r)), last = s.entries.filter(e => under < 0 || e.at < under).at(-1);
    if (last) rows.splice(last.end + 1, 0, row);
    else {
      // A first entry goes under the words already there. Above them, they would be read as its lines.
      const words = rows.findLastIndex((r, i) => i > s.at && (under < 0 || i < under) && r.trim());
      rows.splice((words < 0 ? s.at : words) + 1, 0, cr, row);
    }
  }
  return { id, text: rows.join('\n') + '\n' };
}

/* ---------- choices.md ---------- */
export const parts = menu => menu.groups.flatMap(g => g.parts.map(p => ({ ...p, group: g.id })));
const LINE = /^- (.+?)(?:: (yes|not now|never))?(?: \((\d{4}-\d\d-\d\d)\))?\s*$/i;
const same = (a, b) => a.replace(/[’']/g, '').toLowerCase() === b.replace(/[’']/g, '').toLowerCase();
const WHERE = 'Where to look', LOOKS = 'Pictures';
/** { parts: { name: answer }, places: { name: answer }, pictures: id or null } */
export function readChoices(text, menu) {
  const out = { parts: {}, places: {}, pictures: null }; let part = '';
  for (const row of (text || '').split(/\r?\n/)) {
    if (row.startsWith('## ')) { part = row.slice(3).trim(); continue; }
    const m = row.match(LINE); if (!m) continue;
    if (part === LOOKS) out.pictures = menu.pictures.find(p => same(p.name, m[1]))?.id ?? out.pictures;
    else if (m[2]) { const [list, to] = part === WHERE ? [menu.places, out.places] : part === '' ? [parts(menu), out.parts] : [[], {}]; const p = list.find(x => same(x.name, m[1])); if (p) to[p.name] = m[2].toLowerCase(); }
  }
  return out;
}
/** Has the owner been asked about everything on the menu? */
export const asked = (text, menu) => { const c = readChoices(text, menu); return parts(menu).every(p => c.parts[p.name]); };
/** Writes answers. `set` is { parts, places, pictures }, each optional. */
export function writeChoices(text, menu, set, date = new Date()) {
  const day = shortDate(date), cr = crOf(text || '');
  const rows = ((text?.trim() ? text.replace(/\s*$/, '') : '# What you may look for\n\nMy own answers. Anything not listed is not now.') + cr).split('\n');
  // The rows of a part of the file: '' is what comes before the first heading. A heading that is there twice counts as one part, as it does when read.
  const rowsOf = title => { let part = ''; return rows.flatMap((row, i) => { if (row.startsWith('## ')) { part = row.slice(3).trim(); return []; } return part === title ? [i] : []; }); };
  // Changes the last row that `is` accepts, since the last one is what counts, or adds one after the answers already there.
  const put = (title, is, words) => {
    const row = `- ${words} (${day})${cr}`;
    if (title && !rows.some(r => r.startsWith('## ') && r.slice(3).trim() === title)) { rows.push(cr, `## ${title}${cr}`, cr, row); return; }
    const mine = rowsOf(title), answers = mine.filter(i => LINE.test(rows[i])), old = answers.filter(i => is(rows[i].match(LINE)[1])).at(-1);
    if (old !== undefined) { rows[old] = row; return; }
    if (answers.length) { rows.splice(answers.at(-1) + 1, 0, row); return; }
    const head = title ? rows.findIndex(r => r.startsWith('## ') && r.slice(3).trim() === title) : -1, after = mine.filter(i => rows[i].trim()).at(-1) ?? head;
    rows.splice(after + 1, 0, cr, row);
  };
  const now = readChoices(text, menu);
  for (const p of parts(menu)) { const a = set.parts?.[p.name]; if (a && a !== now.parts[p.name]) put('', n => same(n, p.name), `${p.name}: ${a}`); }
  for (const p of menu.places) { const a = set.places?.[p.name]; if (a && a !== now.places[p.name]) put(WHERE, n => same(n, p.name), `${p.name}: ${a}`); }
  const picture = menu.pictures.find(p => p.id === set.pictures);
  if (picture && picture.id !== now.pictures) put(LOOKS, () => true, picture.name);
  return rows.join('\n') + '\n';
}

/* ---------- a bulk reply, in the owner's words ---------- */
// A wrong yes here reads someone's private mail, so doubt means closed. Four steps:
//   lex        the reply becomes words that each have a kind: a part, a yes, a no, a word nobody knows...
//   clausesOf  the words become clauses, cut at commas, "but", "except" and wherever a no starts something new
//   answer     each clause gets yes, not now, never or "ask", and hands it to what it names
//   bulk       puts it together. What it couldn't read goes in `unknown`, to be asked about
//
// Where to look and pictures: "email" or "matching photos" is an answer to those only as an exact name from menu.places
// or menu.pictures (or one piece of it, like "notes"), or after "where:" or "pictures:". "Photos" and "files" are also
// a part of everyday life, and that's what they mean, unless they come right after a place, as in "notes, photos and files".

const NOT = "(?:do not|don't|dont|would not|wouldn't|wouldnt|won't|wont)";
// [kind, words, more]. The first line that fits wins, so whole phrases come before the words in them. `undo` marks a no
// that turns into a yes behind another no ("don't hide it"), so the two together are never guessed at.
const KINDS = [
  ['yes', `(?:i |we )(?:really |honestly )?${NOT} (?:really )?mind(?: at all)?(?: if you| you)?(?! (?:and|or)\\b)`], ['yes', `${NOT} mind(?= [^,;])(?! (?:and|or)\\b)`],
  ['yes', "(?:i )?(?:have |got )?no (?:problems?|worries|issues?|objections?|limits|restrictions|exceptions)|not an? (?:problem|issue)|(?:i )?(?:do not|don't|dont) see why not|why not"],
  ['yes', "of course|go (?:right )?ahead|go for it|feel free|by all means|be my guest|help yourself|fair game|happy (?:for you to|with|to let you)|(?:i'd|i would) like you to|(?:that )?works(?: for me)?|all good|all right"],
  ['no', "no,? (?:thanks,? |thank you,? )?i'm (?:good|fine|ok|okay|cool)"], ['no', "(?:i |we )(?:really |do |would )*mind(?! (?:and|or)\\b)|i'd (?:really )?mind|no way|(?:under|on|by) no (?:circumstances?|conditions?|account|means)"],
  // Words from the menu used for something else: "never mind", "I love music", "at a loss".
  ['word', "never ?mind(?!,? (?:(?:and|or) )?mood)|mind (?:you|your|the|if|it|me|that)|(?:in|changed?|up|of|on) (?:my |your )?mind|at a loss|in (?:the|a|no) mood|(?:in )?good faith"],
  ['word', "(?:i|i'd|we|you|would|do|really|absolutely) love|love (?:it|that|this|you|to)|(?:you|i|i'll|we|to|will) pay|pay (?:attention|for)"],
  ['word', "(?:not|almost|nearly|mostly|practically|pretty much) (?:quite )?(?:everything|all)|can you|may i|you want|sure (?:if|about|whether)|i'm (?:good|fine|ok|okay|cool)(?= *(?:[,;.!]|$))"],
  ['end', "(?:and )?(?:(?:that's|that is|thats) (?:it|all)|no(?:thing)? more)(?! \\w)"],
  ['never', "(?:do not|don't|dont) (?:you )?(?:dare |even )?(?:ever|ask(?! me (?:first|before)))|not ever|never(?:,? ever)?"],
  ['never', 'off[- ]?limits|lock(?:ed|ing)?(?: up| down| away)?|block(?:ed|ing)?|forbidden|banned|🔒|⛔|🚫', { undo: true }],
  ['fill', "at all|right now|for now|(?:have |take )?a look|literally|thanks(?: so much| a lot)?|thank (?:you|u)(?: so much| very much)?|(?:my|our) close(?= (?:friends?|family)\\b)"],
  ['no', 'stay(?:ing)? (?:well |far |the \\w+ )?(?:away|out|off|clear)(?: of| from)?|steer clear(?: of)?|keep(?:ing)? (?:out|away|off)(?: of| from)?|too (?:private|personal)|to myself|between us', { undo: true }],
  ['no', 'leave|leaving|avoid(?:ing)?|hid(?:e|den|ing)|skip(?:ping)?|omit|ignore|clos(?:ed?|ing)|shut|secret|drop|remove|forget(?: about)?|off|away|wait|later|another time|some other time|next time|tomorrow|❌|👎|✖|🙅', { undo: true }],
  ['no', "(?:isn't|isnt|aren't|arent|ain't|aint|wasn't|weren't)", { is: true }], ['no', "nobody|no one|neither|not(?: now| yet| today)?|no(?! (?:else|more))|nope|nah|nay|zero|stop|cannot|[a-z]+n't|(?:do|wo|ca|does|did|should|would|could|have|has)nt"],
  ['none', 'no(?:thing|ne)(?: yet| today)?|nada|zilch'],
  ['except', 'exclud(?:ed?|es|ing)|except(?:ing)?(?: for)?|besides|(?:other|rather) than|apart from|aside from|without|minus|bar(?:ring)?|save for'], ['plus', 'but also|plus'], ['but', 'but|however|although|though|whereas'],
  ['rest', "(?:everything|anything|all|nothing|no(?:ne|thing)?) (?:else|more)|(?:all )?(?:the )?(?:rest|others?)|else"],
  ['all', '(?:everything|anything|whatever)(?: (?:that )?you (?:want|like|need)| goes)|everything|all of (?:it|them|that|this|those)|all|anything|whatever|the (?:whole )?lot'],
  ['only', 'just|only|solely'], ['fill', 'also|too|as well'],
  ['yes', 'open(?:ed)?|allow(?:ed)?|can|may|add|unlock(?:ed)?|unblock(?:ed)?|welcome|yes to', { verb: true }],
  ['yes', 'yes|yep|yeah|yup|yea|ya|aye|ok|okay|k|fine|sure|good|cool|absolutely|definitely|certainly|alright|includ(?:e|ed|ing)|✅|👍|👌|✔|💯'],
  ['is', "are|were", { many: true }], ['is', "is|'s|was|stays?|remains?"], ['and', 'nor', { nor: true }], ['and', 'and|or'],
  ['fill', "i|i'm|im|me|my|our|we|us|you|your|u|ur|you're|youre|the|a|an|of|be|being|to|in|on|with|into|through|it|its|that|these|those|them|they|this|there|stuff|things?|parts?|side|topics?|areas?|life"],
  ['fill', "please|pls|plz|then|so|well|um|uh|hmm|oh|hi|hey|hello|claude|actually|really|honestly|let's|lets|do|want|look(?:ing)?|read|see(?:ing)?|view(?:ing)?|check(?:ing)?|us(?:e|ing)|touch(?:ing)?|go(?:ing)?|show|dig(?:ging)?|search(?:ing)?|access(?:ing)?|about|at|for|from|keep(?:ing)?|now|yet|both|thx|ty|cheers|even|very|hell|heck|yourself"],
];
const END = "(?![\\p{L}\\p{N}]|'(?!s\\b))", fit = words => new RegExp(`(?:${words})${END}`, 'uy');
const RULES = KINDS.map(([kind, words, more]) => ({ kind, more, at: fit(words) }));
const CARD = /^(?:please )?(?:keep (?:it|them) closed|lock (?:it|them|all of (?:it|them))(?: all)?)$/; // the two answers on the private card
const SKIP = /^(?:let's |please |i'll |maybe )*(?:skip|pass|later|next|ask (?:me )?(?:again )?later|do (?:it|this) later)(?: (?:it|this|that|one|question|all|everything|all of (?:it|them)|for now|please|now|thanks))*$/;
const IFFY = /\b(?:if|unless|until|when|once|before|after|first|ask|provided|assuming|depends|maybe|perhaps|kidding|jk)\b/;
// Words that leave even an everyday part closed until they're asked about.
const UNSURE = /^(?:if|unless|until|ask|depends|maybe|perhaps|provided|assuming|half|some|few|bit|little|certain|most)$/;
// Said anywhere in the same sentence, these turn a yes for a private part into a question: "health, thanks but no", "check with me about money".
const WARY = /\bbut (?:no|nope|nah|not)(?: thanks| thank you)?$|\bexclud|\bto yourself\b|\b(?:check|clear|talk|speak|confirm)(?: it| that| this)? (?:with|to) (?:me|us)\b|\bonly (?:with|when|if|after|the)\b|\bbut (?:only|just)\b|^(?:is|are|was|does|do you|did|should|would|could|what|why|how|which|who)\b/;
const quiet = s => s.toLowerCase().replace(/[’‘]/g, "'"), exact = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Other ways to say a place or a picture, by its name or id in menu.json. */
const ALSO = { Email: ['emails', 'e-mail', 'e-mails', 'gmail'], 'Old chats': ['chats'], 'Old web pages and GitHub': ['web pages'], 'Notes, documents and calendars': ['calendar', 'docs'], 'Photos and old drives': ['files'],
  cmem: ['claude-mem pictures', 'claude-mem paintings', 'painted by you', 'your image model', 'your own model'], shapes: ['drawings'], chatgpt: ['chatgpt'], key: ['my own key', 'my key', 'my own image key'] };
const ALSO_AFTER_LABEL = { photos: ['photos'], cmem: ['claude-mem', 'cmem', 'cmem.ai', 'painted'], key: ['key', 'image key'] };
/** Every name the menu has, longest first, so "drifted from" isn't read as anything shorter. */
function namesOf(menu) {
  const list = parts(menu), names = new Map(), later = [];
  const add = (word, hit) => { word = quiet(word); names.set(word, { ...names.get(word), ...hit }); };
  menu.groups.forEach((g, n) => g.words.forEach(w => add(w, { group: n })));
  list.forEach((p, n) => [p.name, ...p.words].forEach(w => add(w, { part: n })));
  menu.places.forEach((p, n) => [p.name, ...p.name.split(/, | and /), ...(ALSO[p.name] ?? [])].forEach(w => add(w, { place: n })));
  menu.pictures.forEach((p, n) => { [p.name, ...(ALSO[p.id] ?? [])].forEach(w => add(w, { picture: n })); (ALSO_AFTER_LABEL[p.id] ?? []).forEach(w => later.push([w, n])); });
  for (const [w, n] of later) add(w, { onlyAfterLabel: n });
  return [...names].sort((a, b) => b[0].length - a[0].length).map(([word, is]) => ({ is, at: fit(exact(word)) }));
}
/** One way to write each thing: straight quotes, "not family" for "-family", commas for brackets, " ; " for a new line. */
function tidy(reply) {
  const rows = String(reply ?? '').replace(/(\p{L})[’‘ʼ`´′](?=\p{L})/gu, "$1'").normalize('NFKC').toLowerCase().replace(/[\u200b-\u200d\u2060\ufeff\ufe0f]/g, '').split(/\r?\n/), dot = /^\s*(?:[-*•–—]|\d+[.)])\s*/;
  const listed = rows.filter(r => r.trim()).every(r => dot.test(r)) && rows.length > 1;
  return rows.map(r => r.replace(listed ? dot : /^\s*(?:[-*•–—]|\d+[.)])\s+/, '')).join(' ; ')
    .replace(/["“”*_`]/g, ' ').replace(/(^|[^\p{L}])'+|'+(?!\p{L})/gu, '$1 ').replace(/\bw\/(?:o|out)\b/g, 'without').replace(/(^|[\s,;(])[-!](?=\p{L})/gu, '$1not ')
    .replace(/[()[\]{}|]/g, ' , ').replace(/[&+]/g, ' and ').replace(/\//g, ' or ').replace(/\s+/g, ' ').trim();
}
/** The reply as [{ kind, text, from, to, ... }]. A name from the menu is a "hit". */
function lex(text, names) {
  const out = []; let at = 0, label = null, nearPlace = false;
  const fits = re => { re.lastIndex = at; return re.exec(text)?.[0]; };
  const push = (kind, words, more) => { out.push({ kind, text: words, from: at, to: at + words.length, ...more }); at += words.length; };
  // Which of the things this name could be is meant here.
  const meant = is => {
    if (label === 'pictures' && (is.picture ?? is.onlyAfterLabel) !== undefined) return { picture: is.picture ?? is.onlyAfterLabel };
    if (is.place !== undefined && (label === 'where' || nearPlace || is.part === undefined)) return { place: is.place, both: is.part };
    if (is.part !== undefined) return { part: is.part };
    return is.group !== undefined ? { group: is.group } : is.picture !== undefined ? { picture: is.picture } : null;
  };
  while (at < text.length) {
    if (text[at] === ' ') { at++; continue; }
    const begins = !out.length || out.at(-1).kind === 'break', labelled = begins && fits(/(?:where(?: to look)?|pictures?) ?:/y);
    if (labelled) { label = labelled.startsWith('where') ? 'where' : 'pictures'; push('break', labelled, { hard: true, label }); continue; }
    const mark = fits(/[,;.!?]+/y);
    if (mark) {
      const hard = /[^,]/.test(mark), asks = mark.includes('?');
      if (hard) { nearPlace = false; if (/[;.]/.test(mark)) label = null; }
      if (asks) out.push({ kind: 'word', text: '?', from: at, to: at + 1 }); // a question isn't a yes
      push('break', mark, { hard, label }); continue;
    }
    if (/[-–—]/.test(text[at])) { push('dash', text[at]); continue; }
    if (/[:=→]/.test(text[at])) { push('colon', text[at]); continue; }
    // The longer of the two wins: "mind and mood" is a part, "mind you" isn't.
    const rule = RULES.find(r => fits(r.at)), name = names.find(n => fits(n.at) && meant(n.is)), words = rule && fits(rule.at), called = name && fits(name.at);
    if (called && called.length >= (words?.length ?? 0)) { const is = meant(name.is); nearPlace = is.place !== undefined; push('hit', called, is); }
    else if (rule) push(rule.kind, words, rule.more);
    else push('word', fits(/[\p{L}\p{N}']+|./uy));
  }
  return out;
}
const isNo = say => say === 'not now' || say === 'never';
const NEG = ['no', 'none', 'never'], LINKS = ['but', 'except', 'plus'], isNeg = t => NEG.includes(t.kind), covers = t => ['hit', 'all', 'none', 'rest'].includes(t.kind);
/** Words that mean something else next to others: "I'd love my kids", "keep money out", "my health is private". */
function settle(tokens, groups) {
  const says = (t, ...kinds) => !!t && kinds.includes(t.kind), no = t => Object.assign(t, { kind: 'no', undo: true });
  tokens.forEach((t, i) => {
    const before = tokens.slice(0, i), after = tokens.slice(i + 1), next = after[0];
    const last = before.filter(b => !says(b, 'fill', 'colon')).at(-1), kept = before.some(b => /^keep/.test(b.text)), left = before.some(b => /^leav/.test(b.text));
    const side = says(t, 'hit') && t.group !== undefined && !groups[t.group].bulk; // "private", the whole side
    if (t.text === 'love' && (says(next, 'hit') || next?.text === 'my')) t.kind = 'word';
    else if (t.text === 'reading' && (says(next, 'hit', 'word', 'all', 'none', 'rest') || /^(?:about|my|the|through|in|into|it|them|that|those)$/.test(next?.text))) t.kind = 'fill';
    else if (says(t, 'end') && t.text === 'no more' && before.some(b => says(b, 'hit'))) no(t);
    else if (/^(?:out|alone|quiet)$/.test(t.text) && (kept || left || says(last, 'is'))) no(t);
    else if (/^(?:private|personal)$/.test(t.text) && (says(last, 'is') || (kept && (before.some(covers) || /^(?:it|them|that|this)$/.test(before.at(-1).text))))) no(t); // not "keep private closed"
    else if (side && last?.part !== undefined) no(t); // "money private"
    else if (t.text === 'excluded' && before.some(covers)) no(t); // "family excluded" closes what came before it
    else if (t.group !== undefined && after.some(covers) && (says(next, 'colon') || (side && after.find(x => !says(x, 'fill')).part !== undefined))) t.kind = 'title'; // "private: love" names one part, not the whole side
  });
  return tokens;
}
/** Cuts one stretch between commas. Each piece remembers what tied it to the one before: but, except, plus, and, or nothing at all ("run"). */
function cut(tokens, link) {
  const pieces = [{ link, tokens: [] }];
  tokens.forEach((t, i) => {
    const to = tokens.findIndex((x, n) => n > i && LINKS.includes(x.kind)), later = tokens.slice(i + 1, to < 0 ? tokens.length : to);
    const now = pieces.at(-1), used = now.tokens.some(covers), said = now.tokens.filter(x => !['fill', 'and'].includes(x.kind)).at(-1), next = later.find(x => x.kind !== 'fill');
    const trails = t.is || said?.kind === 'is' || !next || next.kind === 'and'; // "money is off limits": the no is about what came before it
    const joined = tokens[i - 1]?.kind === 'and' ? 'and' : 'run';
    if (now.tokens.length && LINKS.includes(t.kind)) pieces.push({ link: t.kind, tokens: [], tied: now.tokens.findLast(x => x.kind === 'all' || (x.group !== undefined && now.link !== 'except' && !now.tokens.some(isNeg))) });
    else if (used && isNeg(t) && !trails && !isNeg(said) && later.some(covers)) pieces.push({ link: joined, tokens: [] });
    pieces.at(-1).tokens.push(t);
  });
  // A yes and a no in one piece: "health is fine and money is not".
  return pieces.flatMap(p => {
    if (!(p.tokens.some(isNeg) && p.tokens.some(t => t.kind === 'yes'))) return [p];
    const out = [{ ...p, tokens: [] }];
    for (const t of p.tokens) if (t.kind === 'and' && out.at(-1).tokens.length) out.push({ link: 'and', tokens: [t] }); else out.at(-1).tokens.push(t);
    return out;
  });
}
/** What one clause says, before anything around it is looked at. */
function clause({ link, tokens, label, tied }, text) {
  const has = kind => tokens.some(t => t.kind === kind), of = test => tokens.findIndex(test), hits = tokens.filter(t => t.kind === 'hit'), left = tokens.filter(t => t.kind === 'word');
  const said = has('never') ? 'never' : has('no') || has('none') ? 'not now' : null, at = of(t => t.kind === 'hit'), lastHit = tokens.findLastIndex(t => t.kind === 'hit');
  const allAt = of(t => t.kind === 'all' || t.kind === 'none'), afterAll = allAt < 0 || at < 0 ? [] : tokens.slice(allAt + 1, at);
  return {
    link, label, tied, tokens, hits, left, said, hard: link === 'hard',
    text: text.slice(tokens[0].from, tokens.at(-1).to),
    but: tokens[0].kind === 'but', except: link === 'except' || tokens[0].kind === 'except', yes: has('yes'), only: has('only'), end: has('end'), rest: has('rest'),
    verb: tokens.some(t => t.verb), is: tokens.some(t => t.kind === 'is'), are: tokens.some(t => t.many), many: tokens.some(t => t.many) || hits.length > 1, lateYes: of(t => t.kind === 'yes') > lastHit, nor: tokens.some(t => t.nor),
    all: (has('all') || has('none')) && (!hits.length || afterAll.some(t => t.kind === 'and' || /^includ/.test(t.text))),
    // A no behind a no ("don't hide money") could mean either.
    unclear: tokens.some((t, i) => isNeg(t) && tokens.slice(i + 1).some((u, n) => (t.undo ? u.kind === 'none' : isNeg(u) && (u.undo || (t.kind === 'none' && u.kind === 'no'))) && !tokens.slice(i + 1, i + 1 + n).some(x => x.kind === 'hit'))),
    trails: !!said && at >= 0 && of(isNeg) > lastHit,
  };
}
function clausesOf(tokens, text, groups) {
  const out = []; let run = [], link = 'start', label = null;
  const close = () => { if (run.some(t => t.kind !== 'and' && t.kind !== 'colon')) { out.push(...cut(settle(run, groups), link).map(p => clause({ ...p, label }, text))); link = 'comma'; } run = []; };
  tokens.forEach((t, i) => {
    if (t.kind === 'dash') {
      const before = run.at(-1), after = tokens[i + 1], rest = tokens.slice(i + 1), to = rest.findIndex(x => x.kind === 'break' || x.kind === 'dash');
      if (!rest.slice(0, to < 0 ? rest.length : to).some(covers)) return; // "health - no"
      close();
      if (after?.kind === 'hit' && (before?.kind === 'all' || (before?.group !== undefined && groups[before.group].bulk))) link = 'except'; // "everyday - family"
    } else if (t.kind === 'break') { close(); if (t.hard && out.length) link = 'hard'; label = t.label; } else run.push(t);
  });
  close();
  return out;
}
// Words that put a condition on a yes. A clause that is all leftovers may be one too, so it holds back the private parts next to it: "health, but ask me first".
const doubtsOthers = c => c.left.length && !(c.hits.length || c.all || c.rest) || c.left.some(t => IFFY.test(t.text));
const unsure = c => c.left.some(t => UNSURE.test(t.text));
function spreadDoubt(clauses) {
  // "Money? Sure." and "money? no" ask and answer themselves.
  clauses.forEach((c, i) => {
    const next = clauses[i + 1], bare = next && !next.hits.length && !next.left.length && !next.all && (next.yes || next.said);
    if (bare && c.hits.length && c.left.length && c.left.every(t => t.text === '?')) { c.left = []; next.answers = true; }
  });
  clauses.forEach((c, i) => {
    if (!doubtsOthers(c)) return;
    for (let n = i + 1; n < clauses.length; n++) { clauses[n].doubt = true; if (clauses[n + 1]?.hard) break; }
    for (let n = i - 1; n >= 0; n--) { clauses[n].doubt = true; if (clauses[n].hard && clauses[n].hits.length) break; }
  });
}
/** Reads "everyday, no family, never money" as answers. Private parts open only when they're named, plainly.
 *  { answers: { part: answer }, places: { place: 'yes' | 'not now' }, pictures: id or null, showPrivate, unknown: [words to ask about] } */
export function bulk(menu, reply) {
  const list = parts(menu), groups = menu.groups, text = tidy(reply), clauses = clausesOf(lex(text, namesOf(menu)), text, groups);
  const named = {}, whole = {}, held = new Set(), places = {}, pictures = new Set(), unknown = new Set();
  let showPrivate = false, only = false, onlyPlaces = false, about = null;
  let last = null; // what the clause before said: { say, trails, kind }. A no carries down a list, "no family, friends".
  const isPrivate = hit => hit.part !== undefined && !groups.find(g => g.id === list[hit.part].group).bulk;
  const kindOf = hit => hit.group !== undefined ? 'group' : hit.part !== undefined ? 'part' : hit.place !== undefined ? 'place' : 'picture';
  const soft = c => c && (c.link === 'comma' || c.link === 'and'), bare = c => c.hits.length && !c.said && !c.yes && !c.only && !c.but && !c.except;
  const loose = c => c.hits.length && c.yes && !c.said && !c.but && !c.verb && !c.is && !c.lateYes; // "ok, health and money are off limits", with or without the comma
  const opened = () => Object.values(whole).includes('yes'), closePrivate = say => groups.filter(g => !g.bulk).forEach(g => { whole[g.id] = say; });

  if (clauses.every(c => SKIP.test(c.text))) return { answers: {}, places: {}, pictures: null, showPrivate: false, unknown: [] };
  readAsWhole(); spreadDoubt(clauses);
  clauses.forEach(one);
  return result();

  /** "Sure", "no thanks" and "keep it closed" are about everything when nothing is named. "Yes, but no family" is everything but that. */
  function readAsWhole() {
    const blank = c => !c.hits.length && !c.all && !c.rest && !c.left.length && !c.label, says = clauses.find(c => c.said);
    if (clauses.every(blank)) {
      if (says && !says.tokens.some(t => t.is) && !says.unclear && !clauses.some(c => c.yes && (c.said || /^(?:and |or )?(?:y|sure)/.test(c.text)))) says.all = true;
      else if (!says && clauses.some(c => c.yes)) clauses.find(c => c.yes).all = true;
      else unknown.add(text); // "isn't", "not sure"
      return;
    }
    const [yes, ...others] = clauses, takesAway = c => c.said || c.except || (c.but && !c.yes);
    if (others.length && blank(yes) && yes.yes && !yes.said && takesAway(others[0]) && others.every(c => c.hits.length && (takesAway(c) || (bare(c) && !c.hard)))) yes.all = true;
  }

  function one(c, i) {
    const before = last, prev = clauses[i - 1], saying = c.hits.map(hit => [hit, sayTo(c, hit)]);
    if (c.link === 'run' && (bare(prev) || loose(prev))) prev.hits.filter(isPrivate).forEach(hit => give(prev, hit, 'ask')); // "health no money": which one is the no for?
    if (bare(c) && c.text === 'private' && prev?.hits.length) prev.hits.filter(hit => isPrivate(hit) || (i === 1 && prev.hits.length === 1 && hit.part !== undefined)).forEach(hit => give(prev, hit, 'doubt')); // "money, private"
    for (const t of c.tokens) if (t.kind === 'title') { about = groups[t.group]; if (!c.hits.length) last = null; }
    for (const [hit, say] of saying) { give(c, hit, say); if (hit.group !== undefined) about = null; }
    if (c.trails && (soft(c) || c.link === 'plus')) reachBack(c, i);
    if (c.label === 'where' && c.all) for (const p of menu.places) places[p.name] = c.said ? 'not now' : 'yes';
    else if (!c.label && (c.all || c.rest) && !(c.rest && c.hits.length)) everything(c, i, before);
    else if (!c.hits.length && c.said && !c.left.length) bareNo(c, i);
    if (c.end && (opened() || Object.values(named).includes('yes'))) only = true;
    if (c.only && !c.said) for (const [hit, say] of saying) if (say === 'yes') { if (hit.place !== undefined) onlyPlaces = true; else if (hit.picture === undefined) only = true; }
    if (saying.length) last = { say: saying.at(-1)[1], trails: c.trails, kind: kindOf(c.hits.at(-1)) };
    else if (c.all || c.rest || c.said || c.yes) last = { say: c.said ?? 'yes', trails: !!c.answers, kind: null };
    const words = c.left.filter(t => t.text !== '?');
    if (words.length && !unknown.has(c.text)) unknown.add(words.map(t => t.text).join(' '));
    else if (c.left.length && !c.hits.length) unknown.add(c.text);
  }

  /** yes, not now, never, or: "maybe" (yes for everyday parts, ask about private ones), "doubt" (not now, or ask about private ones) and "ask". */
  function sayTo(c, hit) {
    const wasNo = isNo(last?.say), kind = kindOf(hit);
    if (c.unclear) return 'ask';
    if (c.except) return wasNo && closedWhole(hit) ? 'maybe' : 'not now'; // "nothing except food" opens food
    if (c.said) return c.said;
    if (c.but && (c.yes || c.only)) return c.is && c.tied && (inside(c.tied, hit) || c.hits.length > 1) ? 'doubt' : 'yes'; // "everything but money is fine" keeps money out
    if (c.but) return last && !wasNo ? 'not now' : 'maybe';
    if (c.yes && wasNo && !last.trails && c.lateYes && !c.are && hit !== c.hits.at(-1)) return 'doubt'; // "no health, money and food is fine": only food is, for sure
    if (c.yes || c.only) return c.link === 'and' && wasNo && !last.trails && !(c.verb || (c.is && !c.many)) ? 'doubt' : 'yes'; // "no health and money ok"
    if (c.nor && !wasNo) return 'not now';
    if (!last || last.say === 'yes') return 'yes';
    if (!wasNo || last.trails || c.link === 'hard' || c.link === 'plus') return 'maybe';
    if (last.kind === 'part' && kind === 'group') return 'ask'; // "no family, patterns"
    if (last.kind && (kind === 'place' || kind === 'picture') !== (last.kind === 'place' || last.kind === 'picture')) return 'maybe';
    return last.say;
  }
  function closedWhole(hit) { return hit.part !== undefined && isNo(whole[list[hit.part].group]); }
  function inside(tied, hit) { return tied.kind !== 'hit' || (hit.part !== undefined && list[hit.part].group === groups[tied.group].id); }

  /** Hands one answer to one thing. This is the only place a private part can open. */
  function give(c, hit, say) {
    const no = isNo(say), ask = () => unknown.add(c.text);
    if (hit.picture !== undefined) {
      const { id } = menu.pictures[hit.picture];
      if (no) pictures.delete(id); else if (say === 'ask') ask(); else pictures.add(id);
    } else if (hit.place !== undefined) {
      if (say === 'ask') ask(); else places[menu.places[hit.place].name] = no ? 'not now' : 'yes';
      if (no && hit.both !== undefined) named[list[hit.both].name] = say; // "no photos" after a place closes both kinds
    } else if (hit.group !== undefined) {
      const g = groups[hit.group];
      if (no) whole[g.id] = say; else if (say === 'ask' || say === 'doubt' || unsure(c)) ask(); else if (g.bulk) whole[g.id] = 'yes'; else showPrivate = true;
    } else {
      const { name } = list[hit.part];
      if (no) { named[name] = say; held.delete(name); }
      else if (isPrivate(hit)) {
        if (say === 'yes' && saysPlainly(c, hit)) { named[name] = 'yes'; held.delete(name); return; }
        if (named[name] === 'yes') delete named[name];
        if (!named[name]) held.add(name);
        ask();
      } else if (c.label) ask();
      else if (say === 'ask' || unsure(c)) { named[name] = 'not now'; ask(); }
      else named[name] = say === 'doubt' ? 'not now' : 'yes';
    }
  }
  /** Nothing left over in the clause or beside it, a "health is" that goes on to say yes, and no other name right next to it ("kids books"). */
  function saysPlainly(c, hit) {
    const i = c.tokens.indexOf(hit), near = [c.tokens.slice(0, i).reverse(), c.tokens.slice(i + 1)].map(side => side.find(t => t.kind !== 'fill'));
    return !c.left.length && !c.doubt && !c.label && (!c.is || c.yes || c.only) && !near.some(t => t?.kind === 'hit') && !wary(hit);
  }
  /** "I'm private about money" names money and the word private, and never says yes. */
  function wary(hit) {
    const from = Math.max(...[';', '.', '!', '?'].map(mark => text.lastIndexOf(mark, hit.from))) + 1, end = text.slice(hit.from).search(/[;.!?]/), to = end < 0 ? text.length : hit.from + end;
    const sentence = text.slice(from, to).trim(), yes = clauses.some(c => c.yes && !c.said && c.tokens[0].from >= from && c.tokens[0].from < to);
    return WARY.test(sentence) || (/(?<!\b(?:it|it's|them|that|that's|is) )\b(?:private|privately|personal)\b/.test(sentence) && !yes);
  }

  /** "Health, love and money are off limits": the no at the end is for the whole list. With "health, money never" nobody knows, so ask about health. */
  function reachBack(c, i) {
    for (let j = i - 1; j >= 0 && (soft(clauses[j + 1]) || clauses[j + 1].link === 'plus') && (bare(clauses[j]) || loose(clauses[j])); j--) {
      const joined = clauses[j + 1].link !== 'comma';
      for (const hit of [...clauses[j].hits].reverse()) {
        if (hit.group !== undefined && !joined) return;
        if (loose(clauses[j])) give(clauses[j], hit, 'doubt');
        else if (joined || c.many) give(clauses[j], hit, c.said);
        else if (isPrivate(hit)) give(clauses[j], hit, 'ask');
      }
    }
  }

  /** "Everything", "nothing", "the rest". Private parts can close this way, never open. */
  function everything(c, i, before) {
    const prev = clauses[i - 1], onlyGroups = prev?.hits.length && prev.hits.every(hit => hit.group !== undefined), names = Object.keys(named);
    if (unsure(c) || c.unclear || (c.said && c.left.length)) { unknown.add(c.text); return; }
    if (c.said && prev && CARD.test(c.text)) return closePrivate(c.said); // the private card's own words, after an answer to the first question
    // "The rest" is the rest of what they were on: "private: love; never the rest", or "love, lock the rest".
    const onPrivate = c.said === 'never' && names.length && !opened() && names.every(name => isPrivate({ part: list.findIndex(p => p.name === name) }));
    const mine = about ? [about] : c.rest && onPrivate ? groups.filter(g => !g.bulk) : groups;
    const nothingMore = c.rest || (onlyGroups && c.tokens.some(t => t.kind === 'none') && !/ of /.test(c.text)); // "everyday, nothing"
    if (c.said && nothingMore) { for (const g of mine) whole[g.id] ??= c.said; return; }
    if (c.said) { for (const name of names) if (named[name] === 'yes') delete named[name]; for (const g of groups) whole[g.id] = c.said; return; }
    if (isNo(before?.say) && !c.yes && !c.rest && soft(c)) { unknown.add(c.text); return; } // "no money, everything"
    if (/\ball of /.test(c.text) && prev?.hits.length && !c.yes) return; // "patterns, all of it"
    for (const g of mine) if (g.bulk) whole[g.id] ??= 'yes'; else showPrivate = true;
  }

  /** A no with nothing named: "health, no". At the end it's about what came before it. Earlier on, it starts a list. */
  function bareNo(c, i) {
    const prev = clauses[i - 1], next = clauses[i + 1];
    if (!prev) return;
    if (next && !next.hard && !c.answers) { // "health, no, money, yes": which one is the no for?
      if (bare(prev) || loose(prev)) prev.hits.filter(hit => hit.group === undefined).forEach(hit => give(prev, hit, 'doubt'));
      return;
    }
    const wasWhole = !prev.said && (prev.all || prev.hits.length) && prev.hits.every(hit => hit.group !== undefined);
    if (CARD.test(c.text) || (wasWhole && /^(?:no|nope|nah)\b/.test(c.text))) return closePrivate(c.said); // "everyday", then "no" to the private side
    for (let j = i - 1; j >= 0; j--) {
      const was = clauses[j];
      if (!was.said) was.hits.forEach(hit => give(was, hit, c.said));
      if (was.hits.length ? !soft(was) || !bare(was) : !was.said) break;
    }
  }

  function result() {
    const answers = {};
    for (const p of list) { const a = named[p.name] ?? (held.has(p.name) ? null : whole[p.group] ?? (only ? 'not now' : null)); if (a) answers[p.name] = a; }
    if (onlyPlaces) for (const p of menu.places) places[p.name] ??= 'not now';
    if (pictures.size > 1) unknown.add([...pictures].map(id => menu.pictures.find(p => p.id === id).name.toLowerCase()).join(' or '));
    showPrivate &&= list.some((p, part) => isPrivate({ part }) && !answers[p.name]);
    return { answers, places, pictures: pictures.size === 1 ? [...pictures][0] : null, showPrivate, unknown: [...unknown] };
  }
}
/** The one receipt, in words. */
export function receipt(menu, answers) {
  const list = parts(menu), of = a => list.filter(p => (answers[p.name] || 'not now') === a), open = of('yes'), locked = of('never'), low = p => (p.short || p.name).replace(/^./, c => c.toLowerCase());
  const names = ps => { const out = []; for (const g of menu.groups) { const mine = ps.filter(p => p.group === g.id); if (!mine.length) continue; const all = { everyday: 'everyday life', patterns: 'your patterns', private: 'the private side' }[g.id] || g.title; if (mine.length === g.parts.length) out.push(all); else if (mine.length > 4) out.push(`the rest of ${all}`); else out.push(...mine.map(low)); } return out.length > 1 ? out.slice(0, -1).join(', ') + ' and ' + out.at(-1) : out[0]; };
  const closed = of('not now');
  return [`Got it. I can see ${open.length} of ${list.length}.`, closed.length && `Closed: ${names(closed)}.`, locked.length && `Locked: ${names(locked)}. I won’t look or bring ${locked.length > 1 ? 'them' : 'it'} up.`, 'Change any of it by saying so, or on the Privacy tab.'].filter(Boolean).join('\n');
}
