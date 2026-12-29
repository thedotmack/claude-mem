// Gets one story ready to share, on the owner's own computer. Nothing here sends anything.
//   draft(story, people, 'cleaned')  personal details already swapped out, each one marked so it can go back
//   draft(story, people, 'as-is')    every word kept, with the names and photos pointed out
//   finished(draft)                  exactly what would go public, and nothing else
// Passwords, account numbers and links to private email come out of both, and can't be put back.

const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December', MON = 'Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec';
const HOLIDAYS = { 'New Year’s Eve': 'December', 'New Year’s Day': 'January', 'New Year’s': 'January', 'Valentine’s Day': 'February', 'St. Patrick’s Day': 'March', 'the Fourth of July': 'July', 'Fourth of July': 'July', Halloween: 'October', Thanksgiving: 'November', 'Christmas Eve': 'December', 'Christmas Day': 'December', Christmas: 'December', Hanukkah: 'December' };
const RELATION = 'mom|mother|mama|dad|father|papa|grandma|grandmother|nana|grandpa|grandfather|aunt|auntie|uncle|cousin|brother|sister|wife|husband|partner|girlfriend|boyfriend|son|daughter|nephew|niece|neighbou?r|boss|manager|coworker|colleague|roommate|bandmate|teacher|professor|coach|trainer|doctor|landlord|client|classmate|friend';
const AFTER_RELATION = new RegExp(`\\b(?:your|my|his|her|their|our|a|an) (?:[a-z]+ )?(?:${RELATION})(,? )$`, 'i');
const PETS = { cat: 'cat', cats: 'cat', dog: 'dog', dogs: 'dog', pet: 'pet', pets: 'pet', bird: 'bird', horse: 'horse', rabbit: 'rabbit' };
const PLACES = {
  'a city': 'New York City|New York|NYC|Manhattan|Brooklyn|Queens|the Bronx|Los Angeles|Chicago|Houston|Phoenix|Philadelphia|Philly|San Antonio|San Diego|Dallas|San Jose|Austin|Jacksonville|Fort Worth|Columbus|Charlotte|San Francisco|Indianapolis|Seattle|Denver|Boston|El Paso|Nashville|Detroit|Portland|Las Vegas|Memphis|Louisville|Baltimore|Milwaukee|Albuquerque|Tucson|Fresno|Sacramento|Kansas City|Atlanta|Omaha|Raleigh|Miami|Oakland|Minneapolis|Tampa|Orlando|New Orleans|Cleveland|Pittsburgh|Cincinnati|St\\. Louis|Salt Lake City|Honolulu|Toronto|Montreal|Vancouver|London|Manchester|Dublin|Edinburgh|Paris|Berlin|Munich|Hamburg|Amsterdam|Brussels|Madrid|Barcelona|Lisbon|Rome|Milan|Vienna|Zurich|Prague|Warsaw|Budapest|Athens|Istanbul|Stockholm|Oslo|Copenhagen|Helsinki|Moscow|Kyiv|Tel Aviv|Dubai|Cairo|Lagos|Nairobi|Johannesburg|Cape Town|Mumbai|Delhi|Bangalore|Bengaluru|Karachi|Lahore|Dhaka|Bangkok|Singapore|Jakarta|Manila|Hanoi|Hong Kong|Shanghai|Beijing|Shenzhen|Taipei|Seoul|Tokyo|Osaka|Kyoto|Sydney|Melbourne|Brisbane|Auckland|Mexico City|Bogot[aá]|Lima|Santiago|Buenos Aires|S[aã]o Paulo|Rio de Janeiro',
  'another state': 'Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|(?:South |North |Central )?Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New Hampshire|New Jersey|New Mexico|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont|Virginia|Washington|West Virginia|Wisconsin|Wyoming',
  'another country': 'the United States|the US|the USA|America|Canada|Mexico|Brazil|Argentina|Chile|Colombia|Peru|Cuba|the UK|the United Kingdom|England|Scotland|Wales|Ireland|France|Germany|Spain|Portugal|Italy|Switzerland|Austria|the Netherlands|Belgium|Denmark|Sweden|Norway|Finland|Iceland|Poland|Czechia|Hungary|Romania|Greece|Turkey|Ukraine|Russia|Israel|Egypt|Morocco|Nigeria|Kenya|South Africa|India|Pakistan|Bangladesh|Nepal|Sri Lanka|Thailand|Vietnam|Cambodia|Indonesia|Malaysia|the Philippines|China|Taiwan|Japan|South Korea|Korea|Australia|New Zealand',
};
// Things everyone knows. They say nothing about who someone is, unless it's where a person works.
const KNOWN = 'People|Internet Explorer|Firefox|Chrome|Safari|Netscape|Windows|Mac|MacBook|iPhone|iPad|iPod|Android|Photoshop|Flash|Google|Gmail|YouTube|Facebook|Instagram|Twitter|TikTok|MySpace|AIM|ICQ|MSN|Skype|Zoom|Slack|Discord|GitHub|Linux|Nintendo|PlayStation|Xbox|Game Boy|Lego|Netflix|Spotify|Amazon|Apple|Microsoft|Uber|Airbnb|Kindle|PayPal|eBay|Craigslist|Wikipedia|Reddit|ChatGPT|OpenAI|Anthropic|Claude Code|Claude-Mem|Claude|AI|TV|DVD|CD|MP3|USB|WiFi|Wi-Fi|OK|English|Spanish|French|German|Italian|Japanese|Chinese|Korean|American|British|Internet|Web|I|I’m|I’d|I’ll|I’ve|God|Santa|Mr|Mrs|Ms|Dr';
const DAYS = 'Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Mondays|Tuesdays|Wednesdays|Thursdays|Fridays|Saturdays|Sundays';
const NAMES = new Set('Aaron Abby Adam Adrian Aidan Aisha Alan Albert Alex Alexa Alexander Alexandra Alexis Alfred Ali Alice Alicia Alison Allison Alyssa Amanda Amber Amelia Amir Amy Ana Andrea Andrew Andy Angela Angelina Anita Anna Anne Annie Anthony Antonio Aria Ariana Arjun Arthur Ash Ashley Audrey Austin Ava Barbara Becky Ben Benjamin Bernard Beth Betty Beverly Bill Billy Blake Bob Bobby Brad Bradley Brandon Brenda Brett Brian Brianna Bruce Bryan Caleb Cameron Camila Carl Carla Carlos Carol Caroline Carolyn Carrie Catherine Chad Charles Charlie Charlotte Chelsea Cheryl Chloe Chris Christian Christina Christine Christopher Cindy Claire Clara Cody Colin Connor Corey Craig Crystal Curtis Cynthia Daisy Dan Daniel Daniela Danielle Danny Darren Dave David Dean Deborah Debbie Denise Dennis Derek Diana Diane Diego Dmitri Don Donald Donna Doris Dorothy Doug Douglas Dylan Ed Eddie Edgar Edward Edwin Elaine Eleanor Elena Eli Elijah Elizabeth Ella Ellen Emily Emma Eric Erica Erik Erin Ethan Eugene Eva Evan Evelyn Fatima Felix Fernando Fiona Frances Francisco Frank Fred Gabriel Gabriela Gary Gavin George Gerald Gina Gloria Gordon Grace Graham Greg Gregory Hailey Hannah Harold Harry Hassan Heather Hector Helen Henry Holly Howard Hugo Ian Ibrahim Igor Isaac Isabel Isabella Ivan Jack Jackie Jackson Jacob Jade Jake James Jamie Jan Jane Janet Janice Jared Jasmine Jason Javier Jay Jean Jeff Jeffrey Jen Jenna Jennifer Jenny Jeremy Jerry Jesse Jessica Jill Jim Jimmy Joan Joanna Joe Joel John Johnny Jon Jonathan Jordan Jorge Jose Joseph Josh Joshua Joyce Juan Judith Judy Julia Julian Julie Justin Karen Karl Kate Katherine Kathleen Kathy Katie Kayla Keith Kelly Ken Kenneth Kevin Kim Kimberly Kyle Larry Laura Lauren Leah Lee Leo Leon Leslie Liam Lily Linda Lisa Logan Louis Lucas Lucia Lucy Luis Luke Lynn Madison Maggie Malik Marcus Margaret Maria Marie Mario Marissa Martha Martin Marvin Mary Mason Mateo Matt Matthew Max Megan Mehmet Melanie Melissa Mia Michael Michelle Miguel Mike Milo Miranda Mohamed Mohammed Molly Monica Morgan Muhammad Nadia Nancy Naomi Natalie Natasha Nathan Neil Nicholas Nick Nicole Nina Noah Nora Norman Olga Oliver Olivia Omar Oscar Owen Pablo Pam Pamela Patricia Patrick Paul Paula Pedro Peggy Penny Pete Peter Phil Philip Phillip Phyllis Priya Rachel Rafael Raj Ralph Randy Raul Ravi Ray Raymond Rebecca Renee Ricardo Richard Rick Ricky Riley Rob Robert Roberto Robin Rodney Roger Ron Ronald Rosa Rosie Ross Roy Ruben Russell Ruth Ryan Sally Sam Samantha Samuel Sandra Sandy Sara Sarah Scott Sean Sebastian Sergio Seth Shane Shannon Sharon Shawn Sheila Shirley Simon Sofia Sonia Sophia Sophie Stacy Stan Stanley Stella Stephanie Stephen Steve Steven Stuart Sue Susan Suzanne Tamara Tammy Tara Ted Teresa Terry Theo Theodore Theresa Thomas Tiffany Tim Timothy Tina Todd Tom Tommy Toni Tony Tracy Travis Trevor Tyler Valerie Vanessa Vera Vicky Victor Victoria Vijay Vincent Virginia Vivian Vladimir Walter Wanda Wayne Wendy Wesley William Xavier Yasmin Yolanda Yusuf Yuki Zach Zachary Zara Zoe'.split(' '));

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), tidy = s => String(s ?? '').replace(/'/g, '’').replace(/\s+/g, ' ').trim();
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : s;
const luhn = s => { const d = s.replace(/\D/g, ''); if (d.length < 13 || d.length > 19) return false; let n = 0; [...d].reverse().forEach((c, i) => { let x = +c; if (i % 2) { x *= 2; if (x > 9) x -= 9; } n += x; }); return n % 10 === 0; };

/* ---------- what never leaves, whatever was picked ---------- */
const SECRETS = [
  /https?:\/\/(?:mail\.google\.com|outlook\.(?:live|office|office365)\.com|mail\.yahoo\.com|mail\.proton\.me|app\.fastmail\.com|www\.icloud\.com\/mail)\S*/gi,
  /\b(?:password|passcode|passphrase|pass word|pin|door code|gate code|alarm code|security code|cvv)\b(?:\s+(?:is|was|to \w+ is))?\s*[:=]?\s*[“"']?(?=\S*[\d!@#$%^&*])[^\s“”"',.;]+[”"']?/gi,
  // One made of letters only, when the words say this is it. "The password was changed" gives nothing away.
  /\b(?:password|passcode|passphrase|pass word)\b\s*(?:(?:is|was)(?:\s*[:=]\s*|\s+(?!(?:[:=]|(?:a|an|the|not|never|always|still|wrong|right|changed|reset|lost|forgotten|expired|required|needed|too|on|in|written|saved|shared|your|my|his|her|their|our)\b)))|[:=]\s*)[“"']?[^\s“”"',.;]+[”"']?/gi,
  /\b(?:account|acct|routing|iban|member|policy|passport|licen[cs]e)\b\s*(?:number|no\.?|#)?\s*[:=]?\s*(?=[A-Z0-9-]*\d{4})[A-Z0-9][A-Z0-9-]{4,}/gi,
  /\b\d{3}-\d{2}-\d{4}\b/g, /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}(?: ?[A-Z0-9]{1,4})?\b/g,
  /\b(?:sk|pk|rk|ghp|gho|xox[abp]|AKIA|AIza|cm_pro)[-_]?[A-Za-z0-9_-]{16,}\b/g,
];
const secrets = t => [...SECRETS.flatMap(r => [...t.matchAll(r)]), ...[...t.matchAll(/\b\d(?:[ -]?\d){12,18}\b/g)].filter(m => luhn(m[0]))].map(m => [m.index, m.index + m[0].length, '', 'secret']);
export const hasSecret = t => secrets(tidy(t)).length > 0;

/* ---------- who is in the story ---------- */
/** `people` are me.md's entries: { name, who, person }. Pets are found by their entry's name, everyone else needs `person`. */
function cast(people) {
  const list = [];
  for (const p of people || []) {
    const name = tidy(p.name), who = tidy(p.who ?? p.now), words = name.split(' '), rel = new RegExp(`^(?:${RELATION})s?$`, 'i'), pet = PETS[name.toLowerCase().replace(/^my /, '')];
    if (pet) { for (const m of who.matchAll(/\b[A-Z][a-zà-ÿ]+\b/g)) if (!/^(Tim(?=e)|Then|And|The|A|An|My|Our|We|They)$/.test(m[0])) list.push({ find: m[0], now: `your ${pet}`, pet }); continue; }
    if (p.person === false) continue;
    const proper = words.filter(w => /^[A-ZÀ-Þ]/.test(w) && !rel.test(w) && !/^(My|The|Our|Old|Big|Little|Mr|Mrs|Ms|Dr)\.?$/i.test(w));
    if (!proper.length) continue; // "Dad" on its own names nobody
    const relation = words.find(w => rel.test(w)) || (who.match(new RegExp(`\\b(${RELATION})\\b`, 'i')) || [])[1] || 'friend';
    const kin = /^(mom|mother|mama|dad|father|papa|grandma|grandmother|nana|grandpa|grandfather)$/i.test(relation), now = kin && words.some(w => rel.test(w)) ? relation.toLowerCase() : `your ${relation.toLowerCase()}`;
    const finds = [...new Set([name, words.some(w => rel.test(w)) ? words.filter(w => rel.test(w) || proper.includes(w)).join(' ') : proper.join(' '), ...proper])].filter(f => f.length > 1);
    for (const find of finds) list.push({ find, now, friend: relation.toLowerCase() === 'friend' && name });
  }
  return list.sort((a, b) => b.find.length - a.find.length);
}

/* ---------- finding details in one line of text ---------- */
const startOf = (t, i) => i === 0 || /(?:[:“"(]\s*|[.?!…][”"’)]*\s+)$/.test(t.slice(0, i)) && !/\b(?:Mr|Mrs|Ms|Dr|St|Jr)\. $/.test(t.slice(0, i));
function spans(t, ctx) {
  // A secret takes its whole sentence with it, so what's left still reads as one.
  const out = secrets(t).map(([a, b, now, kind]) => { while (a > 0 && !startOf(t, a)) a--; while (b < t.length && !/^(?:\s|$)/.test(t.slice(b)) || (b < t.length && !/[.?!…]["”’)]*$/.test(t.slice(a, b)))) b++; return [a, b, now, kind]; }).filter(([a], i, all) => !all.slice(0, i).some(o => a >= o[0] && a < o[1])), taken = (a, b) => out.some(s => a < s[1] && b > s[0]);
  const put = (a, b, now, kind, on = true) => { if (!taken(a, b)) out.push([a, b, now, kind, on]); };
  const each = (re, fn) => { for (const m of t.matchAll(re)) fn(m, m.index, m.index + m[0].length); };
  // Ways to reach someone
  each(/\b[\w.+-]+@[\w-]+\.[\w.]+\b/g, (m, a, b) => put(a, b, 'an email address', 'contact'));
  each(/\bhttps?:\/\/\S+|\bwww\.\S+/gi, (m, a, b) => put(a, b, 'a link', 'contact'));
  each(/(?<![\w.])@[A-Za-z0-9_][\w.-]*\w/g, (m, a, b) => put(a, b, 'a friend', 'person'));
  each(/(?<![\d-])(?:\+?\d{1,3}[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/g, (m, a, b) => put(a, b, 'a phone number', 'contact'));
  each(/(?<![\w+])\+\d(?:(?:[ .-]|\) ?| ?\()?\d){7,14}\b/g, (m, a, b) => put(a, b, 'a phone number', 'contact'));
  each(/\b\d{1,6} (?:[NSEW]\.? )?(?:[A-Z][a-z]+|\d+(?:st|nd|rd|th)) (?:[A-Z][a-z]+ )?(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Place|Pl|Way|Terrace|Parkway|Pkwy)\b\.?(?:,? (?:Apt|Unit|#) ?\w+)?/g, (m, a, b) => put(a, b, 'an address', 'contact'));
  each(/#?\b\d{5,}\b/g, (m, a, b) => put(a, b, 'a number', 'contact'));
  // Exact days and times
  const Y = '((?:19|20)\\d\\d)', D = '\\d{1,2}(?:st|nd|rd|th)?', M = `(${MONTHS}|(?:${MON})\\.?)`, full = x => MONTHS.split('|').find(m => m.startsWith(x.replace('.', '').slice(0, 3)));
  each(new RegExp(`\\b(?:(?:${DAYS}),? )?${M} ${D}(?: to ${D})?(?:,? ${Y})?\\b`, 'g'), (m, a, b) => put(a, b, m[2] ? `${full(m[1])} ${m[2]}` : full(m[1]), 'date'));
  each(new RegExp(`\\b${D} (?:of )?${M}(?:,? ${Y})?\\b`, 'g'), (m, a, b) => put(a, b, m[2] ? `${full(m[1])} ${m[2]}` : full(m[1]), 'date'));
  each(/\b(?:(\d{1,2})[/.-]\d{1,2}[/.-]((?:19|20)?\d\d)|((?:19|20)\d\d)-(\d\d)-\d\d)\b/g, (m, a, b) => put(a, b, m[3] || (m[2].length === 4 ? m[2] : (+m[2] > 60 ? '19' : '20') + m[2]), 'date'));
  for (const [h, month] of Object.entries(HOLIDAYS)) each(new RegExp(`\\b${esc(h)}(?: (?:night|morning|day|eve))?,? ${Y}\\b`, 'gi'), (m, a, b) => put(a, b, `${month} ${m[1]}`, 'date'));
  const T = '\\d{1,2}:\\d\\d(?: ?[AP]\\.?M\\.?)?|\\d{1,2} ?[AP]\\.?M\\b\\.?';
  const hour = x => { const n = parseInt(x, 10); return /[ap]/i.test(x) ? n % 12 + (/p/i.test(x) ? 12 : 0) : n % 24; };
  const part = x => { const h = hour(x); return h < 5 ? 'the middle of the night' : h < 12 ? 'the morning' : h < 17 ? 'the afternoon' : h < 21 ? 'the evening' : 'late evening'; };
  const range = x => { const h = hour(x); return h < 5 ? 'in the middle of the night' : h < 12 ? 'in one morning' : h < 17 ? 'in one afternoon' : 'in one evening'; };
  const end = (m, b) => /\.$/.test(m[0]) && /^(?:$| [A-Z“])/.test(t.slice(b)) ? b - 1 : b; // a stop at the end of a sentence isn't part of "p.m."
  each(new RegExp(`\\bbetween (?:${T}) and (${T})`, 'gi'), (m, a, b) => put(a, end(m, b), range(m[1]), 'date'));
  each(new RegExp(`\\b((?:just )?(?:at|by|before|after|about|around) )?(${T})`, 'gi'), (m, a, b) => put(a, end(m, b), (m[1] ? 'in ' : '') + part(m[2]), 'date'));
  each(/\b(?:Mr|Mrs|Ms|Miss|Dr|Sir|Lady|Coach|Professor|Prof|Officer|Judge|Father|Sister|Rabbi|Pastor|Captain)\b\.? [A-ZÀ-Þ][\wÀ-ÿ-]+(?: [A-ZÀ-Þ][\wÀ-ÿ-]+)?/g, (m, a, b) => { const pet = ctx.cast.find(p => p.pet && m[0].split(' ').some(w => w.startsWith(p.find))); put(a, b, pet || 'someone', 'person'); });
  // People the owner has in me.md, then where someone works, then places
  const shout = t === t.toUpperCase() && /[A-Z]{3}/.test(t);
  for (const p of ctx.cast) each(new RegExp(`(?<![\\wÀ-ÿ])${esc(p.find)}(?![\\wÀ-ÿ])`, shout ? 'gi' : 'g'), (m, a, b) => put(a, b, p, 'person'));
  each(/\b(?:work(?:s|ed|ing)?|job|intern(?:s|ed)?|hired|employed|started|consult(?:s|ed|ing)?) (?:at|for|with|by) ((?:the )?[A-Z][\w&’.-]*(?: (?:[A-Z][\w&’-]*|of|and|&)(?= |$|[.,;:!?]))*)/g, m => { const w = m[1].replace(/[.,]$/, '').replace(/ (?:of|and|&)$/, ''), a = m.index + m[0].indexOf(m[1]); put(a, a + w.length, 'a company', 'company'); });
  each(/\b[A-Z][\w&’-]*(?: [A-Z][\w&’-]*)* (?:Inc|LLC|Ltd|Corp|Corporation|Company|Co|Labs|Studios?|Group|Partners|Bank|Hospital|Clinic|University|College|High School|Middle School|Elementary|Academy|Church|Temple|Synagogue|Mosque)\b\.?/g, (m, a, b) => put(a, b, /Univ|College|School|Elem|Acad/.test(m[0]) ? 'a school' : /Hosp|Clinic/.test(m[0]) ? 'a hospital' : /Church|Temple|Syn|Mosq/.test(m[0]) ? 'a place of worship' : 'a company', 'company'));
  each(/(?<![\w.@/])[A-Za-z0-9-]+\.(?:com|net|org|io|ai|co|app|dev)\b(?!\/)/g, (m, a, b) => put(a, b, 'a company', 'company'));
  for (const [now, list] of Object.entries(PLACES)) each(new RegExp(`(?<![\\w-])(?:${list})(?:, (?:${PLACES['another state']}|[A-Z]{2}))?(?![\\w-])`, 'g'), (m, a, b) => put(a, b, /\ban? $/.test(t.slice(0, a)) && /^ [a-z]/.test(t.slice(b)) ? '' : now, 'place')); // "a Texas accent" is just "an accent"
  // Anything else that looks like a name
  const known = new RegExp(`^(?:${KNOWN}|${DAYS}|${MONTHS}|${Object.keys(HOLIDAYS).map(esc).join('|')})(?:’s)?$`), bit = '[A-ZÀ-Þ][\\wÀ-ÿ’-]*[\\wÀ-ÿ]';
  const titled = (t.match(/\b[A-Z]/g) || []).length > 3 && (t.match(/\b[A-Z]/g) || []).length > .5 * t.split(' ').length; // A Headline Like This
  if (!shout && !titled) each(new RegExp(`(?<![\\w’@-])${bit}(?: ${bit})*`, 'g'), (m, at) => {
    let a = at, w = m[0]; const first = w.split(' ')[0]; if (known.test(w) || new RegExp(`^(?:${KNOWN})\\b`).test(w)) return;
    if (startOf(t, a) && !NAMES.has(first.replace(/’s$/, ''))) { if (first === w) { if (!/^(?:I|It|That|This|There|He|She|They|We|You|Who|What|Every\w+|Nobody|Some\w+|Any\w+|No\w*|One|Another|The|A|An|Mostly|Now|Then|Here|Today|Tomorrow|Everything|Life|Work|Love|Mom|Dad|Grandma|Grandpa|Claude)$/.test(w) && !known.test(w) && /^ (?:is|was|has|had|says|said|writes|wrote|sends|sent|asks|asked|moves|moved|calls|called|answers|answered|gives|gave|plays|played|works|worked|wants|wanted|tells|told|keeps|kept|laughs|laughed)\b/.test(t.slice(a + w.length))) put(a, a + w.length, 'someone', 'maybe', false); return; } a += first.length + 1; w = w.slice(first.length + 1); }
    w = w.replace(/’s$/, ''); const words = w.split(' ');
    if (known.test(w) || words.every(x => known.test(x)) || new RegExp(`\\b(?:${KNOWN})\\b`).test(w)) return;
    const b = a + w.length, before = t.slice(0, a);
    if (NAMES.has(words[0])) return put(a, b, ctx.cast.find(p => p.pet && words[0].startsWith(p.find)) || { find: w, now: 'your friend', friend: w }, 'person');
    if (/\b(?:[Yy]ou and|with|and you and|named|friend|buddy) $/.test(before) || /^,? and you\b/.test(t.slice(b))) return put(a, b, { find: w, now: 'your friend', friend: w }, 'person');
    if (/\b(?:in|to|from|near|outside|around|at|visit(?:s|ed)?|leave|left)(?: the)? $/i.test(before)) return put(a, b, /\bthe $/i.test(before) ? 'place' : 'a place', 'place');
    put(a, b, 'something', 'maybe', false); // probably a song, a film or a brand. Pointed out, and kept.
  });
  return out.sort((x, y) => x[0] - y[0]);
}
/** A line as pieces: plain strings, and { was, now, kind, on } for every detail. `on` means it is swapped out. */
function pieces(text, ctx, on) {
  const t = tidy(text), out = []; let at = 0;
  for (let [a, b, to, kind, start = true] of spans(t, ctx)) {
    let now = typeof to === 'string' ? to : to.now;
    if (typeof to === 'object') { // the first friend is "a friend", then "your friend". A second one is "another friend".
      if (to.friend) { const i = ctx.friends.indexOf(to.friend); if (i < 0) { now = ctx.friends.length ? 'another friend' : 'a friend'; ctx.friends.push(to.friend); } else now = i ? 'your other friend' : 'your friend'; }
    }
    const gap = kind === 'person' && t.slice(0, a).match(AFTER_RELATION)?.[1]; // "your friend Theo" and "your friend, Theo," are just "your friend"
    if (gap) { a -= gap.length; now = ''; if (gap === ', ' && /^, /.test(t.slice(b))) b++; }
    if (startOf(t, a) && now) now = cap(now);
    if (a > at) out.push(t.slice(at, a));
    out.push({ was: t.slice(a, b), now, kind, on: kind === 'secret' || (on && start) }); at = b;
  }
  if (at < t.length) out.push(t.slice(at));
  return out;
}
const fix = s => s.replace(/\s+/g, ' ').replace(/\b([Aa]) (?=[aeiou])/g, '$1n ').replace(/ ([.,;:!?])/g, '$1').replace(/^[,;:.\s]+/, '').replace(/\(\s*\)/g, '').trim();
/** The line as people would read it. */
export const read = ps => fix(ps.map(p => typeof p === 'string' ? p : p.on ? p.now : p.was).join(''));

/* ---------- the draft ---------- */
// `by` is who said it, taken from the source ("me:" in an old chat is the owner). Only without it does this guess. Then `sure` is false, and a cleaned story leaves the words out until the owner says they're theirs.
const mine = c => c.by ? /^(?:you|me|claude)$/i.test(c.by) : c.words ? /^(you\b|claude\b)/i.test(c.when || '') : /\byou\b/i.test((c.text || '').split(/(?<=[.?!])\s+/).at(-1));
/** `mode` is 'cleaned' or 'as-is'. If the skill wrote a cleaned telling (`story.clean`), it starts from that. */
export function draft(story, people, mode) {
  const clean = mode !== 'as-is', from = clean && story.clean ? { ...story, ...story.clean } : story, ctx = { cast: cast(people), friends: [] }, line = t => pieces(t, ctx, clean);
  const heading = t => { const ps = line(t); // "North Ohio, 2006 to today" reads better without "another state, "
    const n = ps.findIndex(p => typeof p === 'string' && /^,/.test(p)); // "Ohio to Maine, 2007" too
    if (clean && n > 0 && ps.slice(0, n).every(p => p.kind === 'place' || /^ (?:to|and|or) $/.test(p))) { const was = ps.slice(0, n).map(p => p.was ?? p).join(''); ps.splice(0, n, { was, now: '', kind: 'place', on: true }); }
    return ps; };
  const title = line(from.title), when = heading(from.when);
  const cards = (from.cards || []).map(c => {
    const text = c.text ? line(c.text) : null, named = text?.some(p => p.kind === 'person'), said = c.words ?? c.quote, sure = !!c.by || !!c.words && /^(?:you|claude)\b/i.test(c.when || ''), theirs = said && !(!(clean && !sure) && mine(c) && !(named && !c.by && !/\byou\b/i.test(c.text.split(/(?<=[.?!])\s+/).at(-1))));
    if (clean && text && theirs && typeof text.at(-1) === 'string') text[text.length - 1] = text.at(-1).replace(/(?:^|(?<=[.?!])) ?[^.?!]*:$/, ''); // "The subject line:" with nothing after it
    return { on: !(clean && c.words && theirs), when: heading(c.when), text, words: c.words ? line(c.words) : null, quote: c.quote ? { on: !(clean && theirs), theirs: !!theirs, sure, line: line(c.quote) } : null,
      photos: (c.photos || []).map(p => ({ src: p.src, wide: !!p.wide, cap: p.cap ? line(p.cap) : null, on: !clean })), look: c.look || c.scene || story.cover || 'open road', theirs: !!theirs, sure };
  });
  return Object.defineProperty({ mode: clean ? 'cleaned' : 'as-is', deep: story.deep, pop: story.pop, title, when, cards, ...(story.thanks?.name && !hasSecret(Object.values(story.thanks).join(' ')) ? { thanks: { ...story.thanks, on: !clean } } : {}) }, 'ctx', { value: ctx });
}
/** Words the owner typed on the last look. They stay as typed, with every detail pointed out. Secrets still come out. */
export const retype = (d, text) => pieces(text, d.ctx, false);
/** A like for their page: its name and where it stands today, without the people and places in it. */
export function like(entry, people) { const ctx = { cast: cast(people), friends: [] }, cut = (s, n) => s.length > n ? s.slice(0, s.lastIndexOf(' ', n - 1)) + '…' : s; return { name: cut(read(pieces(entry.name, ctx, true)), 80), now: cap(cut(read(pieces(entry.now, ctx, true)), 240)) }; }
const lines = d => [d.title, d.when, ...d.cards.filter(c => c.on).flatMap(c => [c.when, c.text, c.words, c.quote?.on && c.quote.line, ...c.photos.filter(p => p.on).map(p => p.cap)])].filter(Boolean);
/** What the owner should see before posting: the names, photos and other people's words still in it. */
export function heads(d) {
  const all = lines(d).flat().filter(p => typeof p === 'object'), still = k => [...new Set(all.filter(p => p.kind === k && !p.on).map(p => p.was))];
  return { people: [...new Set([...still('person'), ...(d.thanks?.on ? [d.thanks.name] : [])])], places: still('place'), companies: still('company'), contact: still('contact'), maybe: still('maybe'), photos: d.cards.filter(c => c.on).flatMap(c => c.photos).filter(p => p.on).length, theirWords: d.cards.filter(c => c.on && c.theirs && (c.words || c.quote?.on)).length, secrets: all.filter(p => p.on && p.kind === 'secret').length, out: all.filter(p => p.on && p.kind !== 'secret').length + (d.thanks && !d.thanks.on ? 1 : 0) };
}
/** The story as it would be posted. No links, no ids, no picture words: only what a card shows. */
export function finished(d) {
  const { on, ...thanks } = d.thanks || {};
  return { title: read(d.title), when: read(d.when), deep: d.deep, pop: d.pop, ...(on ? { thanks } : {}), cards: d.cards.filter(c => c.on).map(c => {
    const o = { when: read(c.when) }, shots = c.photos.filter(p => p.on);
    if (c.words) o.words = read(c.words); else { if (c.text) o.text = read(c.text); if (c.quote?.on) o.quote = read(c.quote.line); }
    if (shots.length) o.photos = shots.map(p => ({ src: p.src, wide: p.wide, ...(p.cap ? { cap: read(p.cap) } : {}) })); else if (!c.words) o.look = c.look;
    return o;
  }).filter(c => c.words || c.text || c.quote || c.photos) };
}
