import { expect, it } from 'bun:test';
import express from 'express';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import type { DatabaseManager } from '../../../../src/services/worker/DatabaseManager.js';
import { PaginationHelper } from '../../../../src/services/worker/PaginationHelper.js';
import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';
import { MemoryRoutes } from '../../../../src/services/worker/http/routes/MemoryRoutes.js';

it('round-trips Shortcut provenance through manual saves, SQLite, details and the source-filtered feed', async () => {
  const store = new SessionStore(':memory:');
  const manager = {
    getSessionStore: () => store, getConnection: () => store.db, getCloudSync: () => null,
  } as unknown as DatabaseManager;
  const app = express();
  app.use(express.json());
  new MemoryRoutes(manager, 'default').setupRoutes(app);
  new DataRoutes(new PaginationHelper(manager), manager, {} as never, {} as never, {} as never, Date.now()).setupRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
  const save = async (input: object) => {
    const response = await fetch(`${base}/memory/save`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project: 'Skydive', ...input }),
    });
    expect(response.status).toBe(200);
    return (await response.json() as {id: number}).id;
  };
  try {
    const sourceOnly = await save({ text: 'Source-only Shortcut note', metadata: { platformSource: 'skydive' } });
    const sourceDetail = await fetch(`${base}/observation/${sourceOnly}?platformSource=skydive`);
    const saved = await sourceDetail.json() as { metadata: string; generated_by_model: string | null; provenance: object };
    expect(JSON.parse(saved.metadata)).toEqual({ platformSource: 'skydive' });
    expect(saved.generated_by_model).toBeNull();
    expect(saved.provenance).toEqual({ platformSource: 'skydive' });

    const metadata = { platformSource: 'Skydive', model: 'fixture-model', producer: 'Skydive', transport: 'Shortcuts' };
    const id = await save({ text: 'Shortcut note', metadata });
    const expected = { ...metadata, platformSource: 'skydive' };
    const detail = await fetch(`${base}/observation/${id}?platformSource=skydive`);
    expect(await detail.json()).toMatchObject({ id, project: 'Skydive', platform_source: 'skydive',
      generated_by_model: 'fixture-model', provenance: expected });
    expect((await fetch(`${base}/observation/${id}?platformSource=claude`)).status).toBe(404);

    const unknown = await save({ text: 'Author known, model unknown', metadata: { platformSource: 'skydive', producer: 'Skydive', transport: 'Shortcuts' } });
    expect(store.getObservationById(unknown)?.generated_by_model).toBeNull();
    expect(store.getObservationById(unknown)?.provenance).toEqual({ platformSource: 'skydive', producer: 'Skydive', transport: 'Shortcuts' });
    const legacy = await save({ text: 'Project alone' });
    expect(store.getObservationById(legacy)?.provenance).toBeUndefined();

    const replay = { sourceFingerprint: 'shortcut-1', source: 'memory-file', platformSource: 'codex', model: 'old' };
    const explicit = await save({ text: 'Explicit note', source: ' Skydive ', model: 'model#1,version',
      provider: 'example', observedModel: 'different', agentType: 'writer', agentId: 'child-1',
      producer: 'Skydive', transport: 'Shortcuts', metadata: replay });
    expect(store.getObservationById(explicit)?.provenance).toEqual({ platformSource: 'skydive',
      model: 'model#1,version', provider: 'example', observedModel: 'different', agentType: 'writer',
      agentId: 'child-1', producer: 'Skydive', transport: 'Shortcuts' });
    expect(await save({ text: 'Replayed', platformSource: 'skydive', source: 'cursor', metadata: replay })).toBe(explicit);
    expect(await save({ text: 'Different source', metadata: replay })).not.toBe(explicit);

    const feed = await fetch(`${base}/observations?project=Skydive&platformSource=skydive`);
    const { items } = await feed.json() as { items: Array<{ id: number, provenance: object }> };
    expect(items.map(row => row.id)).toEqual([explicit, unknown, id, sourceOnly]);
    expect(items[3].provenance).toEqual({ platformSource: 'skydive' });
    expect(items[2].provenance).toEqual(expected);
    expect(JSON.stringify(items)).not.toContain('shortcut-1');

    const model = 'custom/' + 'namespace/'.repeat(24) + 'writer';
    const opaque = { platformSource: 'skydive', model, agentType: 'legacy', agentId: 'old' };
    const long = await save({ text: 'Long model name', metadata: opaque });
    const stored = store.getObservationById(long)!;
    expect(JSON.parse(stored.metadata!)).toEqual(opaque);
    expect(stored.generated_by_model).toBe(model);
    const topLevel = await save({ text: 'Top-level model', model });
    expect(store.getObservationById(topLevel)?.generated_by_model).toBe(model);
    expect(stored.agent_type).toBeNull();
    expect(stored.agent_id).toBeNull();
    expect(stored.provenance).toEqual({ platformSource: 'skydive' });
    expect(await save({ text: 'Long model name', metadata: { platformSource: 'skydive' } })).toBe(long);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
  }
});
