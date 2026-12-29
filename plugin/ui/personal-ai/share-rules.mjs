// What may be public. The page and the worker both use this, so a lock means the same in both.
// A lock always wins. A closed part shows nothing of itself, and nothing here is public until the owner says so.
import { PEOPLE, parts, readChoices, readMe } from './core.mjs';

// me.md's headings, by the part of menu.json they belong to. A heading that isn't here can't go on the public page.
const HEADINGS = [[/food|drink|cook/i, 'Food and drink'], [/music|book|\bshows?\b|game|movie|podcast|\barts?\b/i, 'Music, books, shows, games, art'], [/how i like|things i do|habit/i, 'How you like things done'], [/style|design|clothes|products|things i own/i, 'Style and things'], [/\bplaces?\b|\b(?:road)?trips?\b|travel/i, 'Places and trips'], [/\bwork(?!-?outs?\b)|project/i, 'Work and projects'], [/\bpets?\b/i, 'Pets'], [/joke|saying/i, 'Jokes and sayings'], [/learn|lesson/i, 'Learning']];
export const partOf = heading => HEADINGS.find(([re]) => re.test(heading))?.[1] ?? null;

/** The parts a story touches: what the skill wrote in `parts`, and Family or Friends when someone from there is in it. */
export function storyParts(story, me) {
  const out = new Set((story.parts || []).filter(p => typeof p === 'string'));
  for (const s of me.sections) for (const e of s.entries) if (story.people?.includes(e.id)) out.add(/family/i.test(s.title) || /\b(?:mom|mother|dad|father|grandma|grandmother|grandpa|grandfather|aunt|uncle|cousin|brother|sister|son|daughter|wife|husband)\b/i.test(`${e.name} ${e.now}`) ? 'Family' : s.title === PEOPLE ? 'Friends' : partOf(s.title));
  out.delete(null); return [...out];
}
export function rules(meText, choicesText, menu) {
  const me = readMe(meText), answers = readChoices(choicesText, menu).parts, answer = p => answers[p] ?? 'not now', known = new Set(parts(menu).map(p => p.name));
  return {
    me, answer,
    /** The part that keeps this story private, or null. `was` holds the parts that were open when it was posted, so closing one takes it down. */
    storyBlock: (story, was = []) => storyParts(story, me).concat(was).find(p => answer(p) === 'never' || (was.includes(p) && answer(p) !== 'yes')) ?? null,
    /** The open parts a story touches. A story from before `parts` doesn't say, so it counts as touching every open one. */
    openParts: story => (Array.isArray(story.parts) ? storyParts(story, me) : [...known]).filter(p => answer(p) === 'yes'),
    /** The likes that could be public: their part is open. */
    likes: () => me.sections.flatMap(s => { const p = partOf(s.title); return p && known.has(p) && answer(p) === 'yes' && s.title !== PEOPLE ? [{ title: s.title, entries: s.entries }] : []; }),
    closed: () => me.sections.flatMap(s => { const p = partOf(s.title); return p && s.entries.length && answer(p) !== 'yes' ? [{ title: s.title, part: p, locked: answer(p) === 'never' }] : []; }),
  };
}
