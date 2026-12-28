import { describe, expect, it } from 'bun:test';
import { observationEmbeddingParts } from '../../src/storage/postgres/observation-embeddings.js';

interface ObservationFixture {
  name: string;
  parts: Array<{ part: string; text: string }>;
  narrative?: string | null;
  text?: string | null;
  facts?: string[];
  title?: string | null;
  subtitle?: string | null;
}

const observations: ObservationFixture[] = [
  { name: 'narrative and facts', narrative: 'The gateway moved.', facts: ['DNS changed', 'TLS renewed'],
    parts: [{ part: 'narrative', text: 'The gateway moved.' }, { part: 'fact_0', text: 'DNS changed' }, { part: 'fact_1', text: 'TLS renewed' }] },
  { name: 'blank facts are skipped and the rest renumbered', narrative: 'n', facts: ['a', '', '  ', 'd'],
    parts: [{ part: 'narrative', text: 'n' }, { part: 'fact_0', text: 'a' }, { part: 'fact_1', text: 'd' }] },
  { name: 'legacy text', text: 'imported legacy text', facts: ['f'],
    parts: [{ part: 'text', text: 'imported legacy text' }, { part: 'fact_0', text: 'f' }] },
  { name: 'title and subtitle when nothing else', title: 'A title', subtitle: 'a subtitle',
    parts: [{ part: 'title', text: 'A title\na subtitle' }] },
  { name: 'the Untitled placeholder is dropped', title: 'Untitled', subtitle: 'only the subtitle',
    parts: [{ part: 'title', text: 'only the subtitle' }] },
];

function serverParts(fixture: ObservationFixture): Array<{ part: string; text: string }> {
  return observationEmbeddingParts('discovery', {
    ...(fixture.narrative != null ? { narrative: fixture.narrative } : {}),
    ...(fixture.text != null ? { legacy: { text: fixture.text } } : {}),
    ...(fixture.facts ? { facts: fixture.facts } : {}),
    ...(fixture.title != null ? { title: fixture.title } : {}),
    ...(fixture.subtitle != null ? { subtitle: fixture.subtitle } : {}),
  }, '');
}

describe('Postgres keeps its saved embedding part contract', () => {
  for (const fixture of observations) {
    it(`observation: ${fixture.name}`, () => {
      expect(serverParts(fixture)).toEqual(fixture.parts);
    });
  }

  it('summary: one part per non-empty field, in the same order', () => {
    const summary = {
      request: 'r', investigated: null, learned: 'l', completed: 'c', next_steps: null, notes: 'n',
    };
    expect(observationEmbeddingParts('summary', summary, 'rendered content')).toEqual([
      { part: 'request', text: 'r' }, { part: 'learned', text: 'l' },
      { part: 'completed', text: 'c' }, { part: 'notes', text: 'n' },
    ]);
  });
});
