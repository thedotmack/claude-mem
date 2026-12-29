import { afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { logger } from '../../src/utils/logger.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { validateMode } from '../../src/services/domain/mode-validation.js';
import { resolveSessionMode } from '../../src/services/worker/session/session-mode.js';
import { parseAgentXml } from '../../src/sdk/parser.js';
import { buildInitPrompt, buildObserverSystemPrompt } from '../../src/sdk/prompts.js';
import { bulk, parts, type Menu } from '../../plugin/ui/personal-ai/core.mjs';

/**
 * The folder `claude-mem me` makes picks the personal-ai mode in its
 * .claude-mem.json. What may be looked at is listed once, in
 * plugin/ui/personal-ai/menu.json; the mode and the skill's onboarding.md
 * put that list in words, so these tests hold them to it.
 */

const PLUGIN = join(import.meta.dir, '..', '..', 'plugin');
const read = (...path: string[]): string => readFileSync(join(PLUGIN, ...path), 'utf8');

const TYPES = ['preference', 'moment', 'chapter', 'person', 'artifact', 'name', 'theme', 'thread', 'connection', 'lesson', 'story', 'closed'];
const CONCEPTS = ['still-true', 'long-ago', 'changed', 'guess', 'how-i-work', 'food', 'books', 'family', 'friends', 'gift', 'running-joke', 'voice'];
const CLOSED_TAGS = ['still-true', 'long-ago', 'changed'];

const menu = JSON.parse(read('ui', 'personal-ai', 'menu.json')) as Menu;
const allParts = parts(menu);
const inGroup = (id: string): string[] => allParts.filter(part => part.group === id).map(part => part.name).sort();
const opened = (reply: string): string[] => Object.entries(bulk(menu, reply).answers)
  .filter(([, answer]) => answer === 'yes').map(([name]) => name).sort();

let spies: ReturnType<typeof spyOn>[] = [];

beforeAll(() => {
  ModeManager.getInstance().loadMode('code');
});

beforeEach(() => {
  spies = (['info', 'debug', 'warn', 'error'] as const).map(level => spyOn(logger, level).mockImplementation(() => {}));
});

afterEach(() => {
  spies.forEach(spy => spy.mockRestore());
});

describe('personal-ai mode', () => {
  it('is a complete mode file', () => {
    const file = JSON.parse(read('modes', 'personal-ai.json'));
    expect(validateMode(file)).toEqual([]);
    expect(file.observation_types.map((type: { id: string }) => type.id)).toEqual(TYPES);
    expect(file.observation_concepts.map((concept: { id: string }) => concept.id)).toEqual(CONCEPTS);
  });

  it('runs in the personal folder without changing the global mode', () => {
    const mode = resolveSessionMode({ platformSource: 'claude', modeOverride: 'personal-ai' });
    expect(mode.id).toBe('personal-ai');
    expect(mode.observation_types.map(type => type.id)).toEqual(TYPES);
    expect(ModeManager.getInstance().getActiveModeId()).toBe('code');
  });

  it('prompts the observer to date each note, keeping the skip contract', () => {
    const mode = resolveSessionMode({ platformSource: 'claude', modeOverride: 'personal-ai' });
    const init = buildInitPrompt('personal-ai', 'me-1', 'Follow Sam through the years', mode);
    expect(init).toContain(`<type>[ ${TYPES.join(' | ')} ]</type>`);
    expect(mode.prompts.skip_guidance).toContain('<skip_summary reason="noise" />');
    expect(mode.prompts.skip_guidance).toContain('NEVER WRITE DOWN');
    expect(mode.prompts.field_guidance).toContain('When: 2009-03-14 (exact day)');
    for (const tag of CLOSED_TAGS) expect(mode.prompts.concept_guidance).toContain(tag);
    expect(buildObserverSystemPrompt(mode).length).toBeGreaterThan(0);
  });

  it('knows the files the page and the skill write', () => {
    const { skip_guidance } = JSON.parse(read('modes', 'personal-ai.json')).prompts;
    for (const file of ['me.md', 'choices.md', 'stories.json', 'looks.json', 'page.json']) expect(skip_guidance).toContain(file);
    expect(skip_guidance).not.toContain('stories.md');
    expect(skip_guidance).not.toContain('top-of-mind.json');
  });

  it('starts with every private part of the menu closed', () => {
    const { skip_guidance } = JSON.parse(read('modes', 'personal-ai.json')).prompts;
    const closed = skip_guidance.split('These start closed: ')[1].split('.')[0].toLowerCase();
    for (const name of inGroup('private')) expect(closed).toContain(name.toLowerCase());
  });

  it('falls back to a preference, not a code type, for a note with no type', () => {
    const xml = '<observation><title>2009: black coffee only</title><narrative>The owner said black coffee was the only kind.</narrative></observation>';
    const note = parseAgentXml(xml, 'me-1', resolveSessionMode({ platformSource: 'claude', modeOverride: 'personal-ai' }));
    expect(note.valid && note.observations[0].type).toBe('preference');
  });
});

describe('the /me questions name what the menu holds', () => {
  const onboarding = read('skills', 'me', 'onboarding.md');
  // The short menu: "Everyday   food, music and books, ..." wrapped onto indented lines.
  const shown = onboarding.match(/```\n(Nothing has been read yet[\s\S]*?)```/)![1];
  const line = (title: string): string => shown.match(new RegExp(`^${title} +([\\s\\S]*?)(?=\\n[A-Z\\n])`, 'm'))![1].replace(/\s+/g, ' ');

  for (const [title, id] of [['Everyday', 'everyday'], ['Patterns', 'patterns'], ['Private', 'private']] as const) {
    it(`shows every part of ${id}, in words the reply reader understands`, () => {
      expect(opened(line(title))).toEqual(inGroup(id));
    });
  }

  it('shows no group the menu lacks', () => {
    expect(menu.groups.map(group => group.id)).toEqual(['everyday', 'patterns', 'private']);
  });

  it('means what its table of replies says', () => {
    const answers = (reply: string) => bulk(menu, reply).answers;
    expect(opened('everyday')).toEqual(inGroup('everyday'));
    expect(inGroup('everyday')).toHaveLength(14);
    expect(answers('everyday, no family, never money')).toMatchObject({ Family: 'not now', Money: 'never', Friends: 'yes' });
    expect(answers('love and loss are fine')).toEqual({ Love: 'yes', Loss: 'yes' });
    for (const reply of ['all of it', 'everything', 'sure']) {
      expect(opened(reply)).toEqual([...inGroup('everyday'), ...inGroup('patterns')].sort());
    }
    expect(Object.values(answers('lock the private side'))).toEqual(Array(14).fill('never'));
    for (const reply of ['skip', 'later', '']) expect(answers(reply)).toEqual({});
    // "Nothing yet" on the card settles all 35 parts, so nobody asks again.
    expect(onboarding).toContain('"no everyday, no patterns, no private"');
    expect(Object.values(answers('no everyday, no patterns, no private'))).toEqual(Array(allParts.length).fill('not now'));
  });

  it('gives a reply that sets the parts, the places and the pictures at once', () => {
    const reply = onboarding.match(/me answer "([^"]+)"/)![1];
    expect(bulk(menu, reply)).toMatchObject({ answers: { Family: 'not now', Money: 'never' }, places: { Email: 'yes', 'Old chats': 'yes' }, pictures: 'photos', unknown: [] });
  });

  it('shows stories the page can play', () => {
    const skill = read('skills', 'me', 'SKILL.md');
    const stories = JSON.parse(skill.match(/```json\n([\s\S]*?)```/)![1]) as { cards: { look?: string; words?: string }[]; cover: string }[];
    for (const story of stories) {
      for (const look of [story.cover, ...story.cards.flatMap(card => card.look ?? [])]) expect(look).toMatch(/^[a-z0-9 -]{2,40}$/);
      for (const card of story.cards) expect(!!card.look).not.toBe(!!card.words);
    }
    // A photo is named by its file in pictures/, never by a path or an address.
    expect(skill.match(/"src": "([^"]+)"/)![1]).toMatch(/^[a-z0-9-]+\.(webp|png|jpe?g)$/);
  });
});

describe('the /me skill', () => {
  it('runs only its own command, and carries no scripts', () => {
    const skill = read('skills', 'me', 'SKILL.md');
    expect(skill).toMatch(/^---\nname: me\ndescription: .+\nallowed-tools: (.+)\n---\n/);
    // It reads other people's mail, so what changes the owner's choices or spends money keeps its permission prompt.
    expect(skill.match(/^allowed-tools: (.+)$/m)![1].split(', ')).toEqual(['', ' start', ' where', ' paint'].map(command => `Bash(npx claude-mem me${command})`));
    // Running a film is running a program, so that keeps its prompt too.
    expect(skill.match(/^allowed-tools: (.+)$/m)![1]).not.toContain('film');
    for (const file of ['SKILL.md', 'investigate.md', 'onboarding.md', 'film.md']) {
      const text = read('skills', 'me', file);
      if (file !== 'film.md') expect(text).not.toContain('.mjs');
      expect(text).not.toContain('\u2014');
      expect(text).not.toMatch(/utm_|[?&]from=/);
    }
  });
});
