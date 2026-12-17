import { expect, it } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { PaginationHelper } from '../../../src/services/worker/PaginationHelper.js';
import type { DatabaseManager } from '../../../src/services/worker/DatabaseManager.js';
import { RecordRow } from '../../../src/ui/viewer/components/RecordRow.js';
import type { Summary } from '../../../src/ui/viewer/types.js';

it('keeps existing notes in the real paginated summary row for the viewer', () => {
  const store = new SessionStore(':memory:');
  try {
    const sid = store.createSDKSession('notes-viewer', 'owned-project', 'prompt');
    store.ensureMemorySessionIdRegistered(sid, 'notes-viewer-memory');
    store.storeSummary('notes-viewer-memory', 'owned-project', {
      request: '', investigated: '', learned: '', completed: '', next_steps: '', notes: 'VIEWER_NOTES_KEEP_THIS',
    }, 1);
    const manager = { getSessionStore: () => store } as DatabaseManager;
    const [row] = new PaginationHelper(manager).getSummaries(0, 10, 'owned-project').items;
    expect(row.notes).toBe('VIEWER_NOTES_KEEP_THIS');
    // The summary's opened row shows its Notes section under its own heading.
    const item = { ...(row as unknown as Summary), itemType: 'summary' as const };
    const html = renderToStaticMarkup(React.createElement(RecordRow, { item, open: true, onToggle() {} }));
    expect(html).toContain('VIEWER_NOTES_KEEP_THIS');
    expect(html).toContain('>Notes</h3>');
  } finally { store.close(); }
});
