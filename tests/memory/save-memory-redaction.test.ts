import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { saveMemory } from '../../src/services/memory/save-memory.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { PaginationHelper } from '../../src/services/worker/PaginationHelper.js';
import { _resetRedactionConfigCache } from '../../src/utils/redaction.js';
import { getNativeContentOperation } from '../../src/services/sync/CloudSync.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { NOTION_PROPERTIES, getNotionExporter, resetNotionExporterForTests } from '../../src/services/integrations/NotionExporter.js';

const SECRET = 'sk-ant-' + 'FAKE0'.repeat(5); // anthropic_key pattern, fake value

const ENV_KEYS = [
  'CLAUDE_MEM_REDACT_ENABLED',
  'CLAUDE_MEM_REDACT_GENERIC_ENABLED',
  'CLAUDE_MEM_REDACT_DISABLED_BUILTINS',
  'CLAUDE_MEM_GROK_BOT_INJECT_ENABLED',
  'CLAUDE_MEM_GROK_BOT_AWARENESS_ENABLED',
  'CLAUDE_MEM_NOTION_ENABLED',
] as const;
let original: Array<string | undefined>;

function enableRedaction(enabled: boolean, options: { generic?: boolean } = {}): void {
  process.env.CLAUDE_MEM_REDACT_ENABLED = String(enabled);
  process.env.CLAUDE_MEM_REDACT_GENERIC_ENABLED = options.generic ? 'true' : 'false';
  process.env.CLAUDE_MEM_REDACT_DISABLED_BUILTINS = '';
  _resetRedactionConfigCache();
}

function fakeManager() {
  const store = new SessionStore(':memory:');
  const manager = {
    getConnection: () => store.db,
    getSessionStore: () => store,
    getCloudSync: () => null,
  };
  return { manager, store };
}

beforeEach(() => {
  original = ENV_KEYS.map(key => process.env[key]);
  process.env.CLAUDE_MEM_GROK_BOT_INJECT_ENABLED = 'false';
  process.env.CLAUDE_MEM_GROK_BOT_AWARENESS_ENABLED = 'false';
  process.env.CLAUDE_MEM_NOTION_ENABLED = 'false';
  enableRedaction(true);
});

afterEach(() => {
  ENV_KEYS.forEach((key, index) => {
    if (original[index] === undefined) delete process.env[key];
    else process.env[key] = original[index];
  });
  _resetRedactionConfigCache();
});

describe('saveMemory redaction', () => {
  it('redacts the stored text when enabled', () => {
    const { manager, store } = fakeManager();
    try {
      const result = saveMemory(manager as any, 'notes', { text: `token ${SECRET} done` });
      const row = store.db.query('SELECT title, narrative FROM observations WHERE id = ?').get(result.id);
      expect(row.narrative).not.toContain(SECRET);
      expect(row.title).not.toContain(SECRET);
    } finally { store.close(); }
  });

  it('stores verbatim when disabled (default)', () => {
    enableRedaction(false);
    const { manager, store } = fakeManager();
    try {
      const result = saveMemory(manager as any, 'notes', { text: `token ${SECRET} done` });
      const row = store.db.query('SELECT narrative FROM observations WHERE id = ?').get(result.id);
      expect(row.narrative).toContain(SECRET);
    } finally { store.close(); }
  });

  it('redacts an explicit title carrying a secret; whitespace-only title falls back to derivation', () => {
    const { manager, store } = fakeManager();
    try {
      const a = saveMemory(manager as any, 'notes', { title: `Deploy ${SECRET}`, text: 'plain body' });
      expect(a.title).not.toContain(SECRET);
      const b = saveMemory(manager as any, 'notes', { title: '   ', text: `token ${SECRET} done` });
      expect(b.title).not.toContain(SECRET);
      expect(b.title.length).toBeGreaterThan(0);
    } finally { store.close(); }
  });

  it('redacts metadata values but keeps identity keys; fingerprint replay still deduplicates', () => {
    const { manager, store } = fakeManager();
    try {
      const input = { text: 'a note', metadata: { sourceFingerprint: 'fp-1', note: `see ${SECRET}` } };
      const first = saveMemory(manager as any, 'notes', input);
      const row = store.db.query('SELECT metadata FROM observations WHERE id = ?').get(first.id);
      expect(row.metadata).not.toContain(SECRET);
      expect(row.metadata).toContain('fp-1');
      const replay = saveMemory(manager as any, 'notes', input);
      expect(replay.id).toBe(first.id);
      expect(replay.duplicate).toBe(true);
    } finally { store.close(); }
  });

  for (const key of ['platformSource', 'source'] as const) {
    it(`keeps a redacted ${key} from falling back to a nested source during save and replay`, () => {
      const { manager, store } = fakeManager();
      try {
        const metadata = Object.freeze({ platformSource: 'nested', sourceFingerprint: 'shared', source: 'memory-file' });
        const nested = saveMemory(manager as any, 'notes', { text: 'nested note', metadata });
        const valid = saveMemory(manager as any, 'notes', { text: 'valid override', [key]: 'Other', metadata });
        expect(store.getObservationById(nested.id)?.provenance?.platformSource).toBe('nested');
        expect(store.getObservationById(valid.id)?.provenance?.platformSource).toBe('other');

        const input = Object.freeze({ text: 'redacted source', [key]: SECRET, metadata });
        const saved = saveMemory(manager as any, 'notes', input);
        expect(saved.id).not.toBe(nested.id);
        const row = store.getObservationById(saved.id)!;
        expect(row.provenance).toBeUndefined();
        expect(JSON.parse(row.metadata!)).toEqual({ sourceFingerprint: 'shared', source: 'memory-file' });
        expect(JSON.stringify(row)).not.toContain(SECRET);
        const feed = new PaginationHelper(manager as any);
        const manual = feed.getObservations(0, 10, 'notes', 'claude').items;
        expect(manual.map(item => item.id)).toEqual([saved.id]);
        expect(manual[0].provenance).toBeUndefined();
        expect(feed.getObservations(0, 10, 'notes', 'nested').items.map(item => item.id)).toEqual([nested.id]);
        expect(saveMemory(manager as any, 'notes', input)).toMatchObject({ duplicate: true, id: saved.id });
        expect(metadata.platformSource).toBe('nested');
      } finally { store.close(); }
    });
  }

  it('drops a rejected source without mutating caller metadata when redaction is off', () => {
    enableRedaction(false);
    const { manager, store } = fakeManager();
    try {
      const metadata = Object.freeze({ platformSource: 'nested', producer: 'older', extra: 'kept' });
      const saved = saveMemory(manager as any, 'notes', {
        text: 'unknown source', platformSource: 'unknown', source: 'alias', producer: 'unknown', metadata,
      });
      const row = store.getObservationById(saved.id)!;
      expect(row.provenance).toBeUndefined();
      const stored = JSON.parse(row.metadata!);
      expect(stored.extra).toBe('kept');
      expect(stored).not.toHaveProperty('platformSource');
      expect(metadata.platformSource).toBe('nested');
    } finally { store.close(); }
  });

  it('never copies secrets or redaction markers into model, agent or producer attribution', () => {
    const { manager, store } = fakeManager();
    try {
      const saved = saveMemory(manager as any, 'notes', {
        text: 'a note', source: 'Skydive', model: SECRET, agentId: SECRET,
        metadata: { producer: SECRET, transport: SECRET, observedModel: SECRET, provider: 'example' },
      });
      const row = store.getObservationById(saved.id);
      expect(JSON.stringify(row)).not.toContain(SECRET);
      expect(row?.generated_by_model).toBeNull();
      expect(row?.agent_id).toBeNull();
      expect(row?.provenance).toEqual({ platformSource: 'skydive', provider: 'example' });
    } finally { store.close(); }
  });

  it('toggle off->on creates a clean new row; replay returns the historical row as stored', () => {
    const { manager, store } = fakeManager();
    try {
      enableRedaction(false);
      const raw = saveMemory(manager as any, 'notes', { text: `token ${SECRET}`, metadata: { sourceFingerprint: 'fp-t' } });
      enableRedaction(true);
      const clean = saveMemory(manager as any, 'notes', { text: `token ${SECRET}` });
      expect(clean.id).not.toBe(raw.id);
      const row = store.db.query('SELECT narrative FROM observations WHERE id = ?').get(clean.id);
      expect(row.narrative).not.toContain(SECRET);
      const replay = saveMemory(manager as any, 'notes', { text: `token ${SECRET}`, metadata: { sourceFingerprint: 'fp-t' } });
      expect(replay.id).toBe(raw.id); // historical row returned as stored — assumed, see spec
    } finally { store.close(); }
  });

  it('distinct secrets redacting to identical text deduplicate by content hash', () => {
    const { manager, store } = fakeManager();
    try {
      const a = saveMemory(manager as any, 'notes', { text: `token ${SECRET} done` });
      const b = saveMemory(manager as any, 'notes', { text: `token sk-ant-${'OTHER0'.repeat(5)} done` });
      expect(b.id).toBe(a.id);
    } finally { store.close(); }
  });

  it('refuses oversize text when enabled, stores verbatim when disabled', () => {
    const { manager, store } = fakeManager();
    try {
      const big = 'x'.repeat(1_024 * 1024 + 1);
      expect(() => saveMemory(manager as any, 'notes', { text: big })).toThrow(/redaction limit/);
      enableRedaction(false);
      const ok = saveMemory(manager as any, 'notes', { text: big });
      expect(ok.id).toBeGreaterThan(0);
    } finally { store.close(); }
  });

  it('replays an oversize note saved while redaction was off instead of refusing it', () => {
    const { manager, store } = fakeManager();
    try {
      const big = 'y'.repeat(1_024 * 1024 + 1);
      enableRedaction(false);
      const raw = saveMemory(manager as any, 'notes', { text: big, metadata: { sourceFingerprint: 'fp-big' } });
      enableRedaction(true);
      const replay = saveMemory(manager as any, 'notes', { text: big, metadata: { sourceFingerprint: 'fp-big' } });
      expect(replay.id).toBe(raw.id);
      expect(replay.duplicate).toBe(true);
      const countBefore = (store.db.query('SELECT count(*) AS n FROM observations').get() as any).n;
      expect(() => saveMemory(manager as any, 'notes', { text: big })).toThrow(/redaction limit/);
      expect((store.db.query('SELECT count(*) AS n FROM observations').get() as any).n).toBe(countBefore);
    } finally { store.close(); }
  });

  it('generic patterns redact bearer tokens; innocent prose false positive is pinned', () => {
    enableRedaction(true, { generic: true });
    const { manager, store } = fakeManager();
    try {
      const a = saveMemory(manager as any, 'notes', { text: 'Authorization: Bearer abcdefgh12345678' });
      const rowA = store.db.query('SELECT narrative FROM observations WHERE id = ?').get(a.id);
      expect(rowA.narrative).not.toContain('abcdefgh12345678');
      const b = saveMemory(manager as any, 'notes', { text: 'the password: correcthorse is documented' });
      const rowB = store.db.query('SELECT narrative FROM observations WHERE id = ?').get(b.id);
      expect(rowB.narrative).not.toContain('correcthorse'); // accepted generic-mode false positive (GENERIC_ENABLED)
    } finally { store.close(); }
  });

  it('redacts metadata keys carrying a secret (top-level, nested and in arrays)', () => {
    const { manager, store } = fakeManager();
    try {
      const result = saveMemory(manager as any, 'notes', {
        text: 'a note',
        metadata: { [SECRET]: 'v', nested: { [SECRET]: 1 }, list: [{ [SECRET]: 'x' }] },
      });
      const row = store.db.query('SELECT metadata FROM observations WHERE id = ?').get(result.id);
      expect(row.metadata).not.toContain(SECRET);
    } finally { store.close(); }
  });

  it('keeps metadata.project as the routing project (project limitation)', () => {
    const { manager, store } = fakeManager();
    try {
      const project = `proj-${SECRET}`;
      const result = saveMemory(manager as any, 'notes', { text: 'a note', metadata: { project } });
      expect(result.project).toBe(project);
      const row = store.db.query('SELECT project FROM observations WHERE id = ?').get(result.id);
      expect(row.project).toBe(project);
    } finally { store.close(); }
  });

  it('redacts non-scalar values under identity keys, keeps string identity scalars', () => {
    const { manager, store } = fakeManager();
    try {
      const input = { text: 'a note', metadata: { platformSource: { leak: SECRET }, sourceFingerprint: 'fp-x' } };
      const first = saveMemory(manager as any, 'notes', input);
      const row = store.db.query('SELECT metadata FROM observations WHERE id = ?').get(first.id);
      expect(row.metadata).not.toContain(SECRET);
      expect(row.metadata).toContain('fp-x');
      const replay = saveMemory(manager as any, 'notes', input);
      expect(replay.id).toBe(first.id);
    } finally { store.close(); }
  });

  it('keeps the secret out of the real cloud sync body when enabled', () => {
    const { manager, store } = fakeManager();
    try {
      const result = saveMemory(manager as any, 'notes', { text: `token ${SECRET} done`, metadata: { note: `see ${SECRET}` } });
      const body = getNativeContentOperation(store.db, 'observation', String(result.id), 'test-device')!.operation.body;
      expect(body).not.toContain(SECRET);
    } finally { store.close(); }
  });

  it('keeps the secret out of the real Notion request body when enabled', async () => {
    const settingsSpy = spyOn(SettingsDefaultsManager, 'loadFromFile');
    const fetchSpy = spyOn(globalThis, 'fetch');
    const calls: Array<{ method: string; url: string; body: string }> = [];
    try {
      settingsSpy.mockReturnValue({
        ...SettingsDefaultsManager.getAllDefaults(),
        CLAUDE_MEM_NOTION_ENABLED: 'true',
        CLAUDE_MEM_NOTION_TOKEN: 'ntn_x',
        CLAUDE_MEM_NOTION_DATABASE_ID: '0123456789abcdef0123456789abcdef',
        CLAUDE_MEM_REDACT_ENABLED: 'true',
        CLAUDE_MEM_REDACT_GENERIC_ENABLED: 'false',
        CLAUDE_MEM_REDACT_DISABLED_BUILTINS: '',
      } as any);
      const properties: Record<string, { type: string }> = { Name: { type: 'title' } };
      for (const { name, type } of Object.values(NOTION_PROPERTIES)) properties[name] = { type };
      fetchSpy.mockImplementation(async (url: any, init: any) => {
        calls.push({ method: String(init?.method ?? 'GET'), url: String(url), body: String(init?.body ?? '') });
        if (String(init?.method ?? 'GET') === 'GET') return Response.json({ object: 'database', properties });
        if (String(url).endsWith('/query')) return Response.json({ results: [] });
        if (String(init?.method) === 'PATCH') return Response.json({ object: 'database' });
        return Response.json({ object: 'page', id: 'new-page' });
      });
      _resetRedactionConfigCache();
      resetNotionExporterForTests();
      const { manager, store } = fakeManager();
      try {
        const exporter = getNotionExporter();
        expect(exporter).not.toBeNull();
        const result = saveMemory(manager as any, 'notes', { text: `token ${SECRET} done` });
        expect(result.success).toBe(true);
        await exporter!.idle();
        const creates = calls.filter(call => call.method === 'POST' && call.url.includes('/pages'));
        expect(creates.length).toBe(1);
        expect(creates[0].body).toContain("<redacted type='anthropic_key'/>");
        expect(JSON.stringify(creates)).not.toContain(SECRET);
      } finally { store.close(); }
    } finally {
      settingsSpy.mockRestore();
      fetchSpy.mockRestore();
      resetNotionExporterForTests();
      _resetRedactionConfigCache();
    }
  });
});
