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

  it('projects identical privacy-safe fields on PaginationHelper feed rows', () => {    const pagination = new PaginationHelper({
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
});
