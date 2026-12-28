import { describe, expect, it } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RecordRow, observationText, recordTitle } from '../../src/ui/viewer/components/RecordRow';
import { matchesSearch } from '../../src/ui/viewer/utils/feed-display';
import { KIND_LOOK } from '../../src/ui/viewer/components/RecordKind';
import type { FeedItem, Observation, UserPrompt } from '../../src/ui/viewer/types';

const prompt = (id: number, text: string): UserPrompt => ({
  id, content_session_id: 's', project: 'p', platform_source: 'claude', prompt_number: id, prompt_text: text,
  created_at_epoch: Date.UTC(2026, 10, 15, 18, 0, 0) - id * 1000,
});
const promptRow = (id: number, text: string) => ({ ...prompt(id, text), itemType: 'prompt' as const }) as FeedItem;

describe('folded prompt repeats keep what each one said (G1, PR #6229 review)', () => {
  it('shows an earlier time\'s own words when its case or spacing differ, and not again when they are the same', () => {
    const html = renderToStaticMarkup(<RecordRow item={promptRow(1, 'fix the bug')} open onToggle={() => {}}
      repeats={[prompt(2, 'Fix the BUG'), prompt(3, 'fix the bug'), prompt(4, 'def f():\n    return 1')]} />);
    // The row says how many times it was typed in a row, and the opened row lists the earlier times.
    expect(html).toContain('4 times in a row');
    const earlier = html.slice(html.indexOf('mem-record-repeats'));
    expect(earlier).toContain('Fix the BUG');
    expect(earlier).toContain('def f():\n    return 1');
    // The identical repeat adds its time, id, source and project, not its words a second time.
    expect(earlier.match(/mem-record-repeat-text/g)?.length).toBe(2);
    expect(earlier.match(/>fix the bug</g)).toBeNull();
  });
});

describe('Copy text on an observation (G4, PR #6229 review)', () => {
  const observation: Observation = {
    id: 4242, project: 'p', platform_source: 'claude', type: 'discovery', title: 'Observation title words',
    subtitle: 'Subtitle words', narrative: 'Narrative words', text: null, facts: '["fact alpha","fact beta"]',
    concepts: '["concept-zeta"]', files_read: '["src/read-only-file.ts"]', files_modified: '["src/modified-only-file.ts"]',
    prompt_number: 1, memory_session_id: 'm', content_session_id: 's', created_at: '', created_at_epoch: 1,
  } as Observation;

  it('copies every section the opened row shows, as a summary\'s does, with the row\'s labels in the reader\'s language', () => {
    const copied = observationText(observation, english => `<${english}>`);
    expect(copied).toBe([
      'Observation title words', 'Subtitle words', 'Narrative words',
      '<Facts>\n- fact alpha\n- fact beta', 'concept-zeta', '<read:> src/read-only-file.ts', '<modified:> src/modified-only-file.ts',
    ].join('\n\n'));
  });

  it('shows, copies and finds the body of a text-only observation', () => {
    const item = { ...observation, itemType: 'observation' as const, title: null, subtitle: null, narrative: null,
      text: 'Orchid & violet', facts: null, concepts: null, files_read: null, files_modified: null };
    const html = renderToStaticMarkup(<RecordRow item={item} open onToggle={() => {}} />);
    expect(html).toContain('Orchid &amp; violet');
    expect(observationText(item, english => english)).toBe('Orchid & violet');
    expect(matchesSearch(item, 'violet')).toBe(true);
  });

  it('finds Windows files by the paths shown on the row and the originals in Copy text', () => {
    const read = 'work\\atlas\\src\\api\\report.ts';
    const modified = 'work\\atlas\\docs\\guide.md';
    const item = { ...observation, itemType: 'observation' as const, narrative: 'left\\right',
      files_read: JSON.stringify([read]), files_modified: JSON.stringify([modified]) };
    const html = renderToStaticMarkup(<RecordRow item={item} open onToggle={() => {}} />);
    const copied = observationText(item, english => english);
    for (const [path, label] of [[read, 'src/api/report.ts'], [modified, 'docs/guide.md']]) {
      expect(html).toContain(label);
      expect(copied).toContain(path);
      expect(matchesSearch(item, path)).toBe(true);
      expect(matchesSearch(item, label)).toBe(true);
    }
    expect(matchesSearch(item, 'left/right')).toBe(false);
  });

  it('keeps distinct observation text without repeating the narrative', () => {
    const copy = (text: string | null) => observationText({ ...observation, text }, english => english);
    expect(copy('Other words')).toContain('Narrative words\n\nOther words');
    expect(copy(observation.narrative)).toBe(copy(null));
  });

  it('leaves out what the observation does not have', () => {
    const bare = { ...observation, subtitle: null, narrative: null, facts: '[]', concepts: null, files_read: '[]', files_modified: null } as unknown as Observation;
    expect(observationText(bare, english => english)).toBe('Observation title words');
  });
});

describe('a record row says its kind under its title', () => {
  const observation = (type: string) => ({
    id: 7, project: 'p', platform_source: 'claude', type, title: 'Row title', subtitle: null, narrative: null, text: null,
    facts: '[]', concepts: '[]', files_read: '[]', files_modified: '[]', prompt_number: 1, memory_session_id: 'm',
    content_session_id: 's', created_at: '', created_at_epoch: 1, itemType: 'observation' as const,
  }) as unknown as FeedItem;
  const meta = (html: string) => html.slice(html.indexOf('mem-row-meta'), html.indexOf('mem-record-project'));

  it('in its kind\'s words for a known kind', () => {
    expect(meta(renderToStaticMarkup(<RecordRow item={observation('discovery')} open={false} onToggle={() => {}} />)))
      .toContain(`>${KIND_LOOK.discovery.words(english => english)}<`);
  });

  it('in its own type word for a type outside the known kinds (another mode\'s), not "Other", as its card did', () => {
    const html = meta(renderToStaticMarkup(<RecordRow item={observation('pattern')} open={false} onToggle={() => {}} />));
    expect(html).toContain('>pattern<');
    expect(html).not.toContain(`>${KIND_LOOK.other.words(english => english)}<`);
  });
});

describe('recordTitle unwraps an echoed title label (#3907 follow-up)', () => {
  const observationItem = (title: string | null) => ({
    id: 7, project: 'p', platform_source: 'claude', type: 'discovery', title, subtitle: null, narrative: null, text: null,
    facts: '[]', concepts: '[]', files_read: '[]', files_modified: '[]', prompt_number: 1, memory_session_id: 'm',
    content_session_id: 's', created_at: '', created_at_epoch: 1, itemType: 'observation' as const,
  }) as unknown as FeedItem;
  const english = (words: string): string => words;

  it('falls back to Untitled for a null title', () => {
    expect(recordTitle(observationItem(null), english)).toBe('Untitled');
  });

  it('strips partial and complete echoed labels from stored titles', () => {
    expect(recordTitle(observationItem('**title**: Legacy'), english)).toBe('Legacy');
    expect(recordTitle(observationItem('[**title**: Legacy]'), english)).toBe('Legacy');
  });
});
