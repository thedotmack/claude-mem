import { describe, expect, it } from 'bun:test';
import { humanRequestTitle, requestText } from '../../src/services/work-view/request-projection.mjs';
import { compactText } from '../../src/services/work-view/agent-view.mjs';
import { createHumanCopyInput } from '../../src/services/work-view/human-copy.mjs';
import { fitGeneratedCopy } from '../../src/services/work-view/human-copy-worker.mjs';

describe('work-view text shortening keeps whole code points', () => {
  it('leaves a label at the exact limit unchanged', () => {
    expect(compactText('abc😀', 5)).toBe('abc😀');
  });

  it('requestText steps back one unit when the cut would split an emoji', () => {
    const text = requestText(`${'x'.repeat(1198)}😀 tail`);

    expect(text).toBe(`${'x'.repeat(1198)}…`);
  });

  it('requestText keeps an emoji that ends before the cut', () => {
    expect(requestText(`${'y'.repeat(1197)}😀 tail`)).toBe(`${'y'.repeat(1197)}😀…`);
  });

  it('request titles step back one unit when the cut would split an emoji', () => {
    const title = humanRequestTitle(`${'b'.repeat(98)}😀 and more words after the cut`);

    expect(title).toBe(`${'b'.repeat(98)}…`);
  });

  it('compactText steps back one unit when the cut would split an emoji', () => {
    const text = compactText(`${'c'.repeat(258)}😀 tail`);

    expect(text).toBe(`${'c'.repeat(258)}…`);
  });

  it('generated copy fitting steps back one unit when the cut would split an emoji', () => {
    const fitted = fitGeneratedCopy({ title: `${'d'.repeat(98)}😀 tail`, summary: 'Done.', next: '', workstreams: [] });

    expect(fitted.title).toBe(`${'d'.repeat(98)}…`);
  });

  it('human-copy input steps back one unit when the cut would split an emoji', () => {
    const input = createHumanCopyInput({
      id: 'human-request',
      title: 'Cached display label',
      original: { text: `${'e'.repeat(1598)}😀 tail`, source: 'user-prompt', sourceId: 12 },
      scopeUpdates: [],
      workstreams: [],
    });

    expect(input.original.text).toBe(`${'e'.repeat(1598)}…`);
  });
});
