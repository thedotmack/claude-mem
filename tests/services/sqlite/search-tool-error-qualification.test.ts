import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import { once } from 'node:events';
import type { Server } from 'node:http';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { PaginationHelper } from '../../../src/services/worker/PaginationHelper.js';
import { SearchManager } from '../../../src/services/worker/SearchManager.js';
import { SearchRoutes } from '../../../src/services/worker/http/routes/SearchRoutes.js';
import { TimelineService } from '../../../src/services/worker/TimelineService.js';
import { FormattingService } from '../../../src/services/worker/FormattingService.js';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';
import { projectToolErrorQualification } from '../../../src/shared/tool-error-qualification.js';

const BASE_EPOCH = Date.UTC(2025, 0, 1);

describe('tool error qualification in SQLite search, feed, and HTTP routes', () => {
  let store: SessionStore;
  let search: SessionSearch;
  let server: Server;
  let baseUrl: string;
  let ids: { normal: number; toolErr: number; validationErr: number; malformed: number; stringBool: number };

  beforeEach(async () => {
    ModeManager.getInstance().loadMode('code');
    store = new SessionStore(':memory:');
    search = new SessionSearch(store.db);

    const sessionId = store.createSDKSession('content-alpha', 'alpha', 'needle prompt');
    store.ensureMemorySessionIdRegistered(sessionId, 'memory-alpha');

    const insertObs = (title: string, offsetMs: number, metadata: string | null) => {
      const stored = store.storeObservation('memory-alpha', 'alpha', {
        type: 'bugfix',
        title,
        subtitle: null,
        narrative: 'needle work item',
        facts: [],
        concepts: [],
        files_read: [],
        files_modified: [],
        ...(metadata !== null ? { metadata } : {}),
      }, 1, 0, BASE_EPOCH + offsetMs);
      return stored.id;
    };

    ids = {
      normal: insertObs('Normal observation', 1000, null),
      toolErr: insertObs('Tool error observation', 2000, JSON.stringify({ is_error: true })),
      validationErr: insertObs('Validation error observation', 3000, JSON.stringify({
        is_error: true,
        validationIssues: [{ path: 'cmd', code: 'missing', message: 'LEAK_CHECK' }],
      })),
      malformed: insertObs('Malformed metadata observation', 4000, '{not valid json'),
      stringBool: insertObs('Stringified boolean metadata', 5000, JSON.stringify({ is_error: 'true' })),
    };

    store.storeSummary('memory-alpha', 'alpha', {
      request: 'needle summary',
      investigated: '',
      learned: '',
      completed: '',
      next_steps: '',
      notes: null,
    }, 1, 0, BASE_EPOCH);
    store.saveUserPrompt('content-alpha', 1, 'needle prompt', sessionId);

    const app = express();
    const manager = new SearchManager(search, store, null, new FormattingService(), new TimelineService());
    new SearchRoutes(manager).setupRoutes(app);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected ephemeral TCP port');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(err => (err ? reject(err) : resolve())));
    store.close();
  });

  it('projects hasToolError and validationIssueCount on SessionSearch without leaking raw metadata', () => {
    const all = search.searchObservations('needle', { project: 'alpha', orderBy: 'date_asc' });
    expect(all.map(row => ({
      id: row.id,
      hasToolError: row.hasToolError,
      validationIssueCount: row.validationIssueCount,
    }))).toEqual([
      { id: ids.normal, hasToolError: false, validationIssueCount: 0 },
      { id: ids.toolErr, hasToolError: true, validationIssueCount: 0 },
      { id: ids.validationErr, hasToolError: true, validationIssueCount: 1 },
      { id: ids.malformed, hasToolError: false, validationIssueCount: 0 },
      { id: ids.stringBool, hasToolError: false, validationIssueCount: 0 },
    ]);
    expect(JSON.stringify(all)).not.toContain('LEAK_CHECK');
  });

  it('filters observations by hasToolError=true with or without a text query', () => {
    const withQuery = search.searchObservations('needle', { project: 'alpha', hasToolError: true, orderBy: 'date_asc' });
    expect(withQuery.map(row => row.id)).toEqual([ids.toolErr, ids.validationErr]);

    const filterOnly = search.searchObservations(undefined, { hasToolError: true, orderBy: 'date_asc' });
    expect(filterOnly.map(row => row.id)).toEqual([ids.toolErr, ids.validationErr]);
  });

  it('keeps raw metadata for export callers and omits it from search hydration', () => {
    const exported = store.getObservationsByIds([ids.validationErr])[0];
    expect(exported.metadata).toContain('LEAK_CHECK');
    expect(exported.hasToolError).toBe(true);
    expect(exported.validationIssueCount).toBe(1);

    const searchRow = store.getObservationsByIds([ids.validationErr], { omitMetadata: true })[0];
    expect(searchRow).not.toHaveProperty('metadata');
    expect(searchRow.hasToolError).toBe(true);
    expect(searchRow.validationIssueCount).toBe(1);
    expect(JSON.stringify(searchRow)).not.toContain('LEAK_CHECK');
  });

  it('projects identical privacy-safe fields on PaginationHelper feed rows', () => {
    const pagination = new PaginationHelper({
      getSessionStore: () => store,
    } as ConstructorParameters<typeof PaginationHelper>[0]);
    const page = pagination.getObservations(0, 10, 'alpha');
    const byId = new Map(page.items.map(item => [item.id, item]));

    expect(byId.get(ids.normal)?.hasToolError).toBe(false);
    expect(byId.get(ids.normal)?.validationIssueCount).toBe(0);
    expect(byId.get(ids.toolErr)?.hasToolError).toBe(true);
    expect(byId.get(ids.toolErr)?.validationIssueCount).toBe(0);
    expect(byId.get(ids.validationErr)?.hasToolError).toBe(true);
    expect(byId.get(ids.validationErr)?.validationIssueCount).toBe(1);
    expect(byId.get(ids.malformed)?.hasToolError).toBe(false);
    expect(JSON.stringify(page)).not.toContain('LEAK_CHECK');
  });

  it('supports hasToolError=true over /api/search JSON and viewer routes without leaking raw messages', async () => {
    const jsonRes = await fetch(`${baseUrl}/api/search?format=json&hasToolError=true&orderBy=date_asc`);
    expect(jsonRes.status).toBe(200);
    const jsonBody = await jsonRes.json();
    expect(jsonBody.observations.map((o: { id: number }) => o.id)).toEqual([ids.toolErr, ids.validationErr]);
    expect(jsonBody.sessions).toEqual([]);
    expect(jsonBody.prompts).toEqual([]);
    expect(JSON.stringify(jsonBody)).not.toContain('LEAK_CHECK');

    const viewerRes = await fetch(`${baseUrl}/api/search?format=json&viewer=true&hasToolError=true&query=needle`);
    expect(viewerRes.status).toBe(200);
    const viewerBody = await viewerRes.json();
    expect(viewerBody.observations.map((o: { id: number }) => o.id).sort((a: number, b: number) => a - b))
      .toEqual([ids.toolErr, ids.validationErr]);
    expect(viewerBody.observations.find((o: { id: number }) => o.id === ids.validationErr)).toMatchObject({
      hasToolError: true,
      validationIssueCount: 1,
    });
    expect(viewerBody.sessions).toEqual([]);
    expect(viewerBody.prompts).toEqual([]);
    expect(JSON.stringify(viewerBody)).not.toContain('LEAK_CHECK');
  });

  it('matches the SQL filter and the TypeScript projector across metadata encodings', () => {
    const cases: Array<[string, string, boolean, number]> = [
      ['empty-issues-count', '{"validationIssues":[],"validationIssueCount":2}', true, 2],
      ['empty-issues-false-count', '{"is_error":false,"validationIssues":[],"validationIssueCount":2}', true, 2],
      ['integral-real', '{"validationIssueCount":1.0}', true, 1],
      ['exponent-real', '{"validationIssueCount":1e2}', true, 100],
      ['fractional', '{"validationIssueCount":1.5}', false, 0],
      ['max-safe', '{"validationIssueCount":9007199254740991}', true, 9007199254740991],
      ['above-safe', '{"validationIssueCount":9007199254740992}', false, 0],
      ['huge-real', '{"validationIssueCount":1e300}', false, 0],
      ['empty-issues-zero', '{"validationIssues":[],"validationIssueCount":0}', false, 0],
      ['count-string', '{"validationIssueCount":"2"}', false, 0],
    ];
    const inserted = cases.map(([name, metadata], index) => ({
      name,
      metadata,
      id: store.storeObservation('memory-alpha', 'alpha', {
        type: 'bugfix',
        title: name,
        subtitle: null,
        narrative: 'needle work item',
        facts: [],
        concepts: [],
        files_read: [],
        files_modified: [],
        metadata,
      }, 1, 0, BASE_EPOCH + 10_000 + index).id,
    }));
    const filtered = new Map(
      search.searchObservations('needle', { project: 'alpha', hasToolError: true })
        .map(row => [row.id, row]),
    );

    for (const row of inserted) {
      const projected = projectToolErrorQualification(row.metadata);
      const match = filtered.get(row.id);
      expect({ name: row.name, filtered: !!match, hasToolError: match?.hasToolError ?? false })
        .toEqual({ name: row.name, filtered: projected.hasToolError, hasToolError: projected.hasToolError });
      if (projected.hasToolError) {
        expect(match?.validationIssueCount).toBe(projected.validationIssueCount);
      }
    }
  });

  it('keeps metadata in the explicit export format but not in interactive JSON search', async () => {
    const manager = new SearchManager(search, store, null, new FormattingService(), new TimelineService());
    const exported = await manager.search({ query: 'needle', format: 'export', project: 'alpha' });
    const exportedRow = exported.observations.find((row: { id: number }) => row.id === ids.toolErr);
    expect(exportedRow).toMatchObject({ hasToolError: true, validationIssueCount: 0 });
    expect(exportedRow.metadata).toBe(JSON.stringify({ is_error: true }));

    const validationRow = exported.observations.find((row: { id: number }) => row.id === ids.validationErr);
    expect(validationRow.metadata).toBe(JSON.stringify({ is_error: true, validationIssueCount: 1 }));
    expect(JSON.stringify(exported)).not.toContain('LEAK_CHECK');

    const json = await manager.search({ query: 'needle', format: 'json', project: 'alpha' });
    expect(json.observations.find((row: { id: number }) => row.id === ids.toolErr)).not.toHaveProperty('metadata');
  });

  it('applies hasToolError to by-file searches', async () => {
    const errorId = store.storeObservation('memory-alpha', 'alpha', {
      type: 'bugfix', title: 'File tool error', subtitle: null, narrative: 'failed edit',
      facts: [], concepts: [], files_read: ['src/app.ts'], files_modified: [],
      metadata: JSON.stringify({ is_error: true }),
    }, 1, 0, BASE_EPOCH + 20_000).id;
    store.storeObservation('memory-alpha', 'alpha', {
      type: 'bugfix', title: 'File success', subtitle: null, narrative: 'edited',
      facts: [], concepts: [], files_read: ['src/app.ts'], files_modified: [],
    }, 1, 0, BASE_EPOCH + 21_000);
    store.storeSummary('memory-alpha', 'alpha', {
      request: 'file summary', investigated: '', learned: '', completed: '', next_steps: '', notes: null,
      files_read: ['src/app.ts'],
    }, 1, 0, BASE_EPOCH + 22_000);

    const manager = new SearchManager(search, store, null, new FormattingService(), new TimelineService());
    const { observations, sessions } = await manager.getOrchestrator().findByFile('src/app.ts', {
      project: 'alpha',
      hasToolError: true,
    });
    expect(observations.map(row => row.id)).toEqual([errorId]);
    expect(sessions).toEqual([]);
  });
});
