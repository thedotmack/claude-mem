import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { formatMcpPayload } from '../../../src/servers/mcp-text-format.js';
import { saveMemory } from '../../../src/services/memory/save-memory.js';
import type { DatabaseManager } from '../../../src/services/worker/DatabaseManager.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { getObservationsByFilePath } from '../../../src/services/sqlite/observations/get.js';
import { hydrateViewerSearchRows, PaginationHelper } from '../../../src/services/worker/PaginationHelper.js';
import { RecordRow } from '../../../src/ui/viewer/components/RecordRow.js';
import type { Observation } from '../../../src/ui/viewer/types.js';

function render(observation: Observation): string {
  return renderToStaticMarkup(
    <RecordRow item={{ ...observation, itemType: 'observation' }} open onToggle={() => {}} />,
  );
}

describe('attribution on saved observations', () => {
  let store: SessionStore;
  let feed: PaginationHelper;
  const project = 'Skydive';
  const note = {
    type: 'discovery', title: 'Journal entry', subtitle: 'Manual memory', narrative: 'Daily jump',
    facts: [], concepts: [], files_read: ['src/dive.ts'], files_modified: [],
  };

  beforeEach(() => {
    store = new SessionStore(':memory:');
    feed = new PaginationHelper({ getSessionStore: () => store } as ConstructorParameters<typeof PaginationHelper>[0]);
  });
  afterEach(() => store.close());

  it('carries the same known labels across search, timeline, viewer and selected MCP details', () => {
    const session = store.getOrCreateManualSession(project, 'skydive');
    const labels = { producer: 'Skydive', transport: 'Shortcuts', observedModel: 'source-model', provider: 'local' };
    const metadata = JSON.stringify({ platformSource: 'Skydive', cmem_provenance_v1: { ...labels, private: 'PRIVATE_DATA' } });
    const { id, createdAtEpoch } = store.storeObservation(session, project, {
      ...note, metadata, agent_id: 'agent-1', agent_type: 'writer',
    }, 1, 0, undefined, 'generator-model');
    const expected = { ...labels, platformSource: 'skydive', model: 'generator-model', agentId: 'agent-1', agentType: 'writer' };
    const batch = store.getObservationsByIds([id]);
    const search = new SessionSearch(store.db);
    const [page] = feed.getObservations(0, 5, project).items;
    const [viewer] = hydrateViewerSearchRows(store.db, { observations: [{ id }], sessions: [], prompts: [] }).observations;
    const [hit] = search.searchObservations('jump');
    for (const row of [
      batch[0], store.getObservationById(id), store.getObservationsByIds([id], { omitMetadata: true })[0],
      store.getTimelineAroundObservation(id, createdAtEpoch).observations[0],
      getObservationsByFilePath(store.db, 'src/dive.ts')[0], search.findByFile('src/dive.ts').observations[0],
      search.findByFile('src', { isFolder: true }).observations[0], hit, page, viewer,
      search.searchObservations('jump', { orderBy: 'date_desc' })[0],
    ]) {
      expect(row.provenance).toEqual(expected);
    }
    expect(batch[0].metadata).toBe(metadata);
    for (const row of [page, viewer, hit]) expect(JSON.stringify(row)).not.toContain('PRIVATE_DATA');
    const details = formatMcpPayload('observations', batch).content[0].text;
    const index = formatMcpPayload('search', { observations: [hit] }).content[0].text;
    expect(index).toContain('[via skydive]');
    expect(index).not.toContain('generator-model');
    for (const output of [render(viewer), details]) {
      for (const value of Object.values(expected)) expect(output).toContain(value);
      expect(output).toContain('Producer Skydive');
      expect(output).toContain('Transport Shortcuts');
      expect(output).toContain('Model generator-model');
      expect(output).toContain('Observed model source-model');
      expect(output).not.toContain('PRIVATE_DATA');
    }
  });

  for (const labels of [
    { producer: 'Skydive', transport: 'Shortcuts', model: 'legacy-writer' },
    { producer: 'Skydive', transport: 'Shortcuts' },
    { transport: 'Shortcuts' },
  ]) {
    it(`reads explicit legacy manual labels without modifying storage (${Object.keys(labels).join(', ')})`, () => {
      const session = store.getOrCreateManualSession(project, 'skydive');
      const metadata = JSON.stringify({ platformSource: 'Skydive', ...labels, private: 'PRIVATE_DATA', agentId: 'PRIVATE_DATA' });
      const { id } = store.storeObservation(session, project, { ...note, metadata });
      const expected = { platformSource: 'skydive', ...labels };
      const detail = store.getObservationById(id)!;
      const batch = store.getObservationsByIds([id]);
      const [hit] = new SessionSearch(store.db).searchObservations('jump');
      const [page] = feed.getObservations(0, 5, project, 'skydive').items;
      const [viewer] = hydrateViewerSearchRows(store.db, { observations: [{ id }], sessions: [], prompts: [] }).observations;
      for (const row of [detail, batch[0], hit, page, viewer]) expect(row.provenance).toEqual(expected);
      for (const row of [hit, page, viewer]) expect(JSON.stringify(row)).not.toContain('PRIVATE_DATA');
      for (const output of [render(viewer), formatMcpPayload('observations', batch).content[0].text]) {
        expect(output).toContain('Transport Shortcuts');
        if (labels.producer) expect(output).toContain('Producer Skydive');
        else expect(output).not.toContain('Producer ');
        if (labels.model) expect(output).toContain('Model legacy-writer');
        else expect(output).not.toContain('Model ');
        expect(output).not.toContain('PRIVATE_DATA');
      }
      expect(store.db.query('SELECT generated_by_model, metadata FROM observations WHERE id = ?').get(id))
        .toEqual({ generated_by_model: null, metadata });
    });
  }

  it('does not restore flat metadata when explicit manual labels were suppressed', () => {
    const manager = { getSessionStore: () => store, getCloudSync: () => null } as unknown as DatabaseManager;
    const metadata = { producer: 'stale', transport: 'stale', model: 'stale' };
    const { id } = saveMemory(manager, project, {
      text: 'An explicit note', model: '[REDACTED]', producer: 'unknown', transport: 'unknown', metadata,
    });
    expect(store.getObservationById(id)?.provenance).toBeUndefined();
    expect(JSON.parse(store.getObservationById(id)!.metadata!)).toMatchObject(metadata);
    const nested = saveMemory(manager, project, {
      text: 'Another note', producer: '[REDACTED]',
      metadata: { ...metadata, cmem_provenance_v1: { producer: 'stale', extra: 'kept' } },
      transport: 'Shortcuts', model: 'known',
    });
    const row = store.getObservationById(nested.id)!;
    expect(row.provenance).toEqual({ transport: 'Shortcuts', model: 'known' });
    expect(JSON.parse(row.metadata!).cmem_provenance_v1.extra).toBe('kept');
  });

  for (const [kind, raw, model] of [
    ['legacy ambiguous', 'requested-alias', undefined],
    ['unreported', undefined, undefined],
    ['reported', 'served-writer', 'served-writer'],
  ] as const) {
    it(`keeps ${kind} automatic writer attribution consistent across reads and display`, () => {
      const sid = store.createSDKSession('live-content', project, 'Read the example', undefined, 'codex');
      store.ensureMemorySessionIdRegistered(sid, 'auto-session');
      const fields = kind === 'legacy ambiguous' ? undefined : { producer: 'observer', provider: 'example' };
      const metadata = JSON.stringify({ model: 'requested-alias', cmem_provenance_v1: fields });
      const { id } = store.storeObservation('auto-session', project, { ...note, subtitle: null, metadata }, 1, 0, undefined, raw);
      const detail = store.getObservationById(id)!;
      const batch = store.getObservationsByIds([id]);
      const [page] = feed.getObservations(0, 5, project).items;
      const [hit] = new SessionSearch(store.db).searchObservations('jump');
      expect(detail.generated_by_model).toBe(raw ?? null);
      for (const row of [detail, batch[0], page, hit]) {
        expect(row.provenance).toEqual({ platformSource: 'codex', ...fields, ...(model && { model }) });
      }
      expect(JSON.stringify(page)).not.toContain('requested-alias');
      for (const output of [render(page), formatMcpPayload('observations', batch).content[0].text]) {
        expect(output).not.toContain('requested-alias');
        if (model) expect(output).toContain('Model served-writer');
        else expect(output).not.toContain('Model ');
      }
    });
  }

  for (const [platformSource, producer] of [['skydive', 'Skydive'], ['skydive', undefined], [undefined, undefined]] as const) {
    it(`keeps transport separate with source ${platformSource ?? 'omitted'} and producer ${producer ?? 'omitted'}`, () => {
      const session = store.getOrCreateManualSession(project, platformSource);
      const labels = { transport: 'Shortcuts', ...(producer && { producer }) };
      const metadata = JSON.stringify({ platformSource, cmem_provenance_v1: labels });
      const { id } = store.storeObservation(session, project, { ...note, metadata });
      const [page] = feed.getObservations(0, 5, project).items;
      expect(page.provenance).toEqual({ ...(platformSource && { platformSource }), ...labels });
      const details = formatMcpPayload('observations', store.getObservationsByIds([id])).content[0].text;
      for (const output of [render(page), details]) {
        expect(output).toContain('Transport Shortcuts');
        expect(output).not.toContain('Producer Shortcuts');
        if (producer) expect(output).toContain('Producer Skydive');
        else expect(output).not.toContain('Producer ');
        expect(output).not.toMatch(/Model |Observed model |Agent type |Agent ID |Provider /);
      }
    });
  }

  it('keeps source and model unknown on a manual note with only a project and a legacy routing default', () => {
    const session = store.getOrCreateManualSession(project);
    const { id } = store.storeObservation(session, project, { ...note, metadata: '{unreadable' });
    const batch = store.getObservationsByIds([id]);
    expect(batch[0]).not.toHaveProperty('platform_source');
    expect(batch[0]).not.toHaveProperty('provenance');
    expect(formatMcpPayload('observations', batch).content[0].text).not.toContain('[via');
    const [page] = feed.getObservations(0, 5, project, 'claude').items;
    expect(page.platform_source).toBe('claude'); // The filter and session link remain compatible.
    expect(render(page)).toContain('>Manual<');
    expect(render(page)).not.toContain('>claude<');
    expect(render(page)).not.toContain('>Model ');
  });

  for (const source of [null, 'skydive']) {
    it(`displays ${source ?? 'unknown source'} for a legacy observation without a session`, () => {
      // Model a historical orphan in this test's disposable in-memory database.
      store.db.run('PRAGMA foreign_keys = OFF');
      const { lastInsertRowid } = store.db.prepare(`
        INSERT INTO observations (memory_session_id, project, type, title, created_at, created_at_epoch, metadata)
        VALUES ('missing-session', ?, 'discovery', 'Journal entry', '2026-01-01', 1767225600000, ?)
      `).run(project, source ? JSON.stringify({ platformSource: 'Skydive' }) : null);
      store.db.run('PRAGMA foreign_keys = ON');
      const id = Number(lastInsertRowid);
      const [page] = feed.getObservations(0, 5, project).items;
      const [viewer] = hydrateViewerSearchRows(store.db, { observations: [{ id }], sessions: [], prompts: [] }).observations;
      for (const row of [page, viewer, store.getObservationById(id), store.getObservationsByIds([id])[0]]) {
        expect(row?.platform_source || null).toBe(source);
        expect(row?.provenance?.platformSource ?? null).toBe(source);
      }
      expect(render(viewer)).toContain(`>${source ?? 'Unknown source'}<`);
      expect(render(page)).not.toContain('>claude<');
    });
  }

  for (const source of ['skydive', 'claude']) {
    it(`shows an explicit ${source} source without inventing a model`, () => {
      const session = store.getOrCreateManualSession(project, source);
      store.storeObservation(session, project, { ...note, metadata: JSON.stringify({ platformSource: source }) });
      const [page] = feed.getObservations(0, 5, project).items;
      expect(page.provenance).toEqual({ platformSource: source });
      expect(render(page)).toContain(`>${source}<`);
      expect(render(page)).not.toContain('>Model ');
    });
  }
});
