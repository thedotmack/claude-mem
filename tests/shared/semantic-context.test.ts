import { describe, expect, it } from 'bun:test';
import { renderSemanticContext, SEMANTIC_CONTEXT_MAX_CHARS, unwrapLeadingFieldLabel } from '../../src/shared/semantic-context.js';

describe('renderSemanticContext', () => {
  it('renders a header, then title, date and narrative per item', () => {
    expect(renderSemanticContext([
      { title: 'Retry limit raised', narrative: 'Raised it to five.', date: '2026-10-04' },
      { title: null, narrative: null, date: '' },
    ])).toBe([
      '## Relevant Past Work (semantic match)\n',
      '### Retry limit raised (2026-10-04)',
      'Raised it to five.',
      '',
      '### Observation ()',
      '',
    ].join('\n'));
  });

  it('is empty for no items', () => {
    expect(renderSemanticContext([])).toBe('');
  });

  it('stays inside the hook output limit, keeping every title and the best matches in full', () => {
    const note = 'Billing export: ' + 'check the ledger, then rerun the job. '.repeat(400);
    const context = renderSemanticContext([
      { title: 'Best match', narrative: 'Raised it to five.', date: '2026-10-04' },
      { title: 'Long saved note', narrative: note, date: '2026-10-05' },
      { title: 'Third match', narrative: 'Never reached. '.repeat(20), date: '2026-10-06' },
    ]);
    expect(context.length).toBeLessThanOrEqual(SEMANTIC_CONTEXT_MAX_CHARS);
    expect(context).toContain('Raised it to five.');
    expect(context).toContain('### Long saved note (2026-10-05)\nBilling export: check the ledger');
    expect(context).toContain('… (shortened)');
    expect(context).toContain('### Third match (2026-10-06)');

    // Twenty matches of ordinary length are the most the limit setting allows.
    const many = renderSemanticContext(Array.from({ length: 20 }, (_, i) => (
      { title: `Match ${i}`, narrative: 'An ordinary narrative. '.repeat(35), date: '2026-10-04' })));
    expect(many.length).toBeLessThanOrEqual(SEMANTIC_CONTEXT_MAX_CHARS);
    expect(many).toContain('### Match 19 (2026-10-04)');
  });

  it('strips an echoed title label from stored titles but leaves narrative text untouched', () => {
    const context = renderSemanticContext([
      { title: '**title**: Stored legacy', narrative: 'Body quoting **title**: mid-text stays.', date: '2026-10-04' },
    ]);

    expect(context).toContain('### Stored legacy (2026-10-04)');
    expect(context).toContain('Body quoting **title**: mid-text stays.');
    expect(context).not.toContain('**title**: Stored legacy');
  });
});

describe('unwrapLeadingFieldLabel', () => {
  it('unwraps the complete label wrapper for the emitting field', () => {
    expect(unwrapLeadingFieldLabel('[**title**: Example]', 'title', true)).toBe('Example');
    expect(unwrapLeadingFieldLabel('[**title**: Example]', 'title', false)).toBe('Example');
  });
  it('strips the partial label echo only when partial is allowed', () => {
    expect(unwrapLeadingFieldLabel('**title**: Example', 'title', true)).toBe('Example');
    expect(unwrapLeadingFieldLabel('**title**: Example', 'title', false)).toBe('**title**: Example');
  });
  it('unwraps a multiline complete wrapper', () => {
    expect(unwrapLeadingFieldLabel('[**title**: line1\nline2]', 'title', true)).toBe('line1\nline2');
  });
  it('strips at most one echo', () => {
    expect(unwrapLeadingFieldLabel('**title**: **title**: Example', 'title', true)).toBe('**title**: Example');
  });
  it('heals a leading-space legacy value at render time', () => {
    expect(unwrapLeadingFieldLabel('  **title**: Example', 'title', true)).toBe('Example');
  });
  it('leaves other-field labels, bare brackets, mid-sentence mentions and case variants untouched', () => {
    expect(unwrapLeadingFieldLabel('[**subtitle**: x]', 'title', true)).toBe('[**subtitle**: x]');
    expect(unwrapLeadingFieldLabel('**subtitle**: x', 'title', true)).toBe('**subtitle**: x');
    expect(unwrapLeadingFieldLabel('[Example]', 'title', true)).toBe('[Example]');
    expect(unwrapLeadingFieldLabel('About **title**: x things', 'title', true)).toBe('About **title**: x things');
    expect(unwrapLeadingFieldLabel('**Title**: Example', 'title', true)).toBe('**Title**: Example');
  });
  it('empty inner or label alone leaves the value unchanged; nullish becomes empty', () => {
    expect(unwrapLeadingFieldLabel('[**title**: ]', 'title', true)).toBe('[**title**: ]');
    expect(unwrapLeadingFieldLabel('**title**:', 'title', true)).toBe('**title**:');
    expect(unwrapLeadingFieldLabel('**title**:   ', 'title', true)).toBe('**title**:   ');
    expect(unwrapLeadingFieldLabel(null, 'title', true)).toBe('');
    expect(unwrapLeadingFieldLabel(undefined, 'title', true)).toBe('');
  });
});

describe('renderSemanticContext label echo', () => {
  it('stored partial-label title renders without the label', () => {
    const out = renderSemanticContext([{ title: '**title**: Stored', narrative: 'N', date: '2026-01-01' }]);
    expect(out).toContain('### Stored (2026-01-01)');
    expect(out).not.toContain('**title**:');
  });
  it('null title still falls back to Observation', () => {
    const out = renderSemanticContext([{ title: null, narrative: 'N', date: '2026-01-01' }]);
    expect(out).toContain('### Observation (2026-01-01)');
  });
});
