import { expect, it } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemorySearchResults } from '../../src/ui/viewer/components/MemorySearchResults';
import { useFeedDeletes } from '../../src/ui/viewer/hooks/useFeedItemDelete';
import type { Summary } from '../../src/ui/viewer/types';

function Results({ learned }: { learned: string }) {
  const summary: Summary = {
    id: 7, project: 'alpha', session_id: 's', platform_source: 'claude', created_at_epoch: 0,
    request: 'Related #68090', learned,
  };
  return <MemorySearchResults query="#6809" page={{
    url: '/api/search', phase: 'ready', nextOffset: null, rows: [{ ...summary, itemType: 'summary' }],
  }} onLoadMore={() => {}} deletes={useFeedDeletes(() => {})} />;
}

it('centers the excerpt and highlights only the complete copied id', () => {
  const learned = 'First #68090 ' + 'a'.repeat(240) + ' see #6809.';
  const html = renderToStaticMarkup(<Results learned={learned} />);
  expect(html).toContain('Related #68090');
  expect(html).toContain('see <mark>#6809</mark>.');
  expect(html).not.toContain('First');
});

it('does not manufacture a match by clipping a longer id at the excerpt edge', () => {
  const learned = '#6809' + 'a'.repeat(180) + '#68090 and more';
  const html = renderToStaticMarkup(<Results learned={learned} />);
  expect(html.match(/<mark>/g)).toHaveLength(1);
});
