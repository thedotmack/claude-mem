import { describe, it, expect } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import { RecordRow } from '../../src/ui/viewer/components/RecordRow';
import type { FeedItem } from '../../src/ui/viewer/types';

const viewerTemplate = readFileSync(join(import.meta.dir, '../../src/ui/viewer-template.html'), 'utf-8');

function makePrompt(text: string): FeedItem {
  return {
    itemType: 'prompt',
    id: 1,
    content_session_id: 'sess',
    project: 'proj',
    platform_source: 'claude',
    prompt_number: 1,
    prompt_text: text,
    created_at_epoch: Date.UTC(2026, 9, 13, 12, 0, 0),
  };
}

// 16 lines x 121 chars + 15 newlines = 1,951 chars — sized after the ~2k-char
// automation prompt measured in #4757 (1,952 chars, 16 lines, 835px card).
const LONG_TEXT = Array.from({ length: 16 }, (_, i) =>
  `Run orchestration loop step ${String(i + 1).padStart(2, '0')}: inspect the staged diff, reconcile it against pending queue entries, note results.`
    .slice(0, 121)
    .padEnd(121, ' ')
).join('\n');

const render = (text: string, open: boolean) =>
  renderToStaticMarkup(React.createElement(RecordRow, { item: makePrompt(text), open, onToggle: () => {} }));

// #4757: a long prompt rendered verbatim pushed the rest of the timeline off screen. A prompt is now one row whose
// title is its words, kept to their first lines by the stylesheet; its whole text is one press away, in place.
describe('a long prompt stays one row (#4757)', () => {
  it('draws a closed prompt as one row titled with its words, says it is a prompt, and holds no full text below it', () => {
    const html = render(LONG_TEXT, false);
    expect(html).toContain('mem-record--prompt');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('<span>Prompt</span>');
    expect(html).not.toContain('mem-record-details');
  });

  it('shows the whole text, spacing and line breaks kept, once the row is opened', () => {
    const html = render(LONG_TEXT, true);
    expect(html).toContain('aria-expanded="true"');
    const details = html.slice(html.indexOf('mem-record-details'));
    expect(details).toContain(`<p class="mem-record-text mem-record-prompt">${LONG_TEXT}</p>`);
  });

  it('bounds a prompt row\'s title to its first lines in the stylesheet, and keeps the opened words\' spacing', () => {
    const title = viewerTemplate.match(/\.mem-record--prompt \.mem-row-title\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(title).toContain('-webkit-line-clamp: 2');
    expect(title).toMatch(/overflow\s*:\s*hidden/);
    expect(viewerTemplate.match(/\.mem-record-prompt\s*\{([^}]*)\}/)?.[1]).toContain('white-space: pre-wrap');
  });
});
