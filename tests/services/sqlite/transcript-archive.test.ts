import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import {
  appendArchivedEvents, readArchivedTurn, saveArchivedTurn, saveMetaObservation, searchArchivedEvents,
} from '../../../src/services/sqlite/transcript-archive.js';

let store: SessionStore;
let turn: { sessionDbId: number; promptNumber: number };
const projects = ['demo'];
const at = 1_790_000_000_000;
const query = 'Why did the canary fail?';
const search = () => searchArchivedEvents(store.db, { projects, query });
const read = () => readArchivedTurn(store.db, { ...turn, projects });
const write = (text = 'canary failed') => saveArchivedTurn(store.db, {
  ...turn, events: [{ role: 'tool_result', text, createdAtEpoch: at }],
});

beforeEach(() => {
  store = new SessionStore(':memory:');
  const sessionDbId = store.createSDKSession('local', 'demo', 'ship it', undefined, 'codex');
  store.saveUserPrompt('local', 1, 'ship it', sessionDbId);
  turn = { sessionDbId, promptNumber: 1 };
});
afterEach(() => store.close());

describe('local transcript archive', () => {
  it('reads an old database without creating an archive', () => {
    expect(search()).toEqual([]);
    expect(read().events).toEqual([]);
    expect(store.db.query("SELECT 1 FROM sqlite_master WHERE name='transcript_events'").get()).toBeNull();
  });

  it('keeps the unrelated table an old release left under the same name, and archives beside it', () => {
    // Releases before the current migration runner created this empty-by-default table.
    store.db.exec(`
      CREATE TABLE transcript_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, project TEXT, event_index INTEGER NOT NULL,
        event_type TEXT, raw_json TEXT NOT NULL, captured_at TEXT NOT NULL, captured_at_epoch INTEGER NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(session_id) ON DELETE CASCADE, UNIQUE(session_id, event_index)
      );
      CREATE INDEX idx_transcript_events_session ON transcript_events(session_id, event_index);
      PRAGMA foreign_keys = OFF;
      INSERT INTO transcript_events (session_id, event_index, raw_json, captured_at, captured_at_epoch)
        VALUES ('old', 1, '{"kept":true}', '2025-09-01', 1);
      PRAGMA foreign_keys = ON;
    `);
    expect(search()).toEqual([]);
    expect(read().events).toEqual([]);
    write();
    write();
    expect(search()).toHaveLength(1);
    expect(read().events.map(event => event.text)).toEqual(['canary failed']);
    expect(store.db.query('SELECT raw_json FROM legacy_transcript_events').all()).toEqual([{ raw_json: '{"kept":true}' }]);
  });

  it('finds a slot without reading the rest of the turn, also in an archive made before the index existed', () => {
    const lookups = [
      `SELECT 1 FROM transcript_events WHERE session_db_id=1 AND prompt_number=1 AND slot='turn' LIMIT 1`,
      `SELECT digest,partial FROM transcript_events WHERE session_db_id=1 AND prompt_number=1 AND slot='tool:1' ORDER BY sequence`,
    ];
    const append = (db: Database, slot: string, text: string) =>
      appendArchivedEvents(db, turn, slot, [{ role: 'tool_result', text }]);
    const expectSlotLookups = (db: Database) => {
      for (const sql of lookups) {
        const plan = (db.prepare('EXPLAIN QUERY PLAN ' + sql).all() as { detail: string }[]).map(row => row.detail).join('; ');
        expect(plan).toContain('session_db_id=? AND prompt_number=? AND slot=?');
        expect(plan).not.toContain('TEMP B-TREE');
      }
    };

    append(store.db, 'tool:1', 'first');
    expectSlotLookups(store.db);

    const earlier = Database.deserialize(store.db.serialize());
    try {
      earlier.exec('DROP INDEX idx_transcript_events_slot');
      expect(readArchivedTurn(earlier, { ...turn, projects }).events).toHaveLength(1);
      append(earlier, 'tool:2', 'second');
      expectSlotLookups(earlier);
      append(earlier, 'tool:1', 'first, revised');
      expect(readArchivedTurn(earlier, { ...turn, projects }).events.map(event => event.text)).toEqual(['second', 'first, revised']);
    } finally {
      earlier.close();
    }
  });

  it('round-trips long Unicode output in independently seekable gzip fragments', () => {
    const text = 'x'.repeat(7999) + '🤔 canary ' + 'deploy output\n'.repeat(18_000) + 'done';
    write(text);
    const first = read();
    expect(first.events.length).toBe(16);
    const rest = readArchivedTurn(store.db, { ...turn, projects, cursor: first.nextCursor!, limit: 64 });
    expect(rest.nextCursor).toBeNull();
    expect([...first.events, ...rest.events].map(e => e.text).join('')).toBe(text);
    expect(store.db.query("SELECT hex(substr(payload,1,2)) AS magic FROM transcript_events LIMIT 1").get())
      .toEqual({ magic: '1F8B' });
    expect(store.db.query("SELECT body FROM transcript_event_fts LIMIT 1").get()).toEqual({ body: null });
    store.db.run("UPDATE transcript_events SET payload=x'00' WHERE sequence=1");
    expect(search()[0]).toMatchObject({ part: 1, sequence: 2, sourceObservationIds: [] });
    expect(() => read()).toThrow();
  });

  it('bounds search to the project, platform and dates, with no FTS operators or private content', () => {
    write('canary <private>secret</private> failed');
    expect(search()[0].excerpt).not.toContain('secret');
    expect(searchArchivedEvents(store.db, { projects, query: 'secret' })).toEqual([]);
    expect(searchArchivedEvents(store.db, { projects: [], query })).toEqual([]);
    expect(searchArchivedEvents(store.db, { projects: ['other'], query })).toEqual([]);
    expect(searchArchivedEvents(store.db, { projects, query, platformSource: 'claude' })).toEqual([]);
    expect(searchArchivedEvents(store.db, { projects, query, dateStart: at + 1 })).toEqual([]);
    expect(searchArchivedEvents(store.db, { projects, query, dateEnd: at - 1 })).toEqual([]);
    expect(searchArchivedEvents(store.db, { projects, query: '"canary" OR (', dateStart: at, dateEnd: at })).toHaveLength(1);
  });

  it('matches the text once, before it looks at events and sessions', () => {
    write();
    const searches: string[] = [];
    const db = new Proxy(store.db, {
      get(target, key) {
        if (key === 'prepare') {
          return (sql: string) => {
            if (sql.includes('transcript_event_fts MATCH')) searches.push(sql);
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const excludeTurn = { ...turn, promptNumber: 2 };
    expect(searchArchivedEvents(db, { projects, query, excludeTurn })).toHaveLength(1);
    expect(searches).toHaveLength(1);

    const plan = store.db.prepare('EXPLAIN QUERY PLAN ' + searches[0])
      .all('"canary"', 'demo', turn.sessionDbId, 2, 5) as { detail: string }[];
    expect(plan[0].detail).toContain('transcript_event_fts');
    expect(plan[1].detail).toContain('SEARCH e USING INTEGER PRIMARY KEY');
  });

  const find = (word: string) => searchArchivedEvents(store.db, { projects, query: word });
  // How every earlier release indexed an event.
  const writeWithOldIndex = (text: string) => {
    write(text);
    const { id } = store.db.query('SELECT id FROM transcript_events').get() as { id: number };
    store.db.query('DELETE FROM transcript_event_fts WHERE rowid=?').run(id);
    store.db.query('INSERT INTO transcript_event_fts(rowid,body) VALUES(?,?)').run(id, text);
  };
  const thai = 'เมื่อวานรีสตาร์ทเซิร์ฟเวอร์แล้ว คิวการชำระเงินยังค้าง';

  it('finds words in scripts written without spaces and words with combining marks', () => {
    for (const [text, words] of [
      ['今天支付队列卡住了，我们决定重启worker进程。', ['支付队列', '重启', '重启worker', 'worker', '队列 重启']],
      ['支払いキューが止まったのでサーバーを再起動した。', ['キュー', 'サーバー', '再起動']],
      ['결제 대기열이 멈춰서 서버를 재시작했다.', ['대기열', '서버']],
      ['পেমেন্ট সারি আটকে গিয়েছিল, আমরা সার্ভার আবার চালু করেছি।', ['সার্ভার', 'সারি']],
      ['Máy chủ ở Đà Nẵng bị kẹt.', ['Đà Nẵng'.normalize('NFD'), 'kẹt'.normalize('NFD')]],
    ] as Array<[string, string[]]>) {
      write(text);
      for (const word of words) expect([word, find(word).map(hit => hit.excerpt)]).toEqual([word, [text]]);
    }
  });

  it('finds a single Han character inside a clause and still skips lone Latin letters and digits', () => {
    const text = '数据库锁超时。x 7';
    write(text);
    expect(find('锁').map(hit => hit.excerpt)).toEqual([text]);
    expect(find('x')).toEqual([]);
    expect(find('7')).toEqual([]);
  });

  it('keeps the characters of an unspaced word together, in order and in one clause', () => {
    write('队伍支持付费，列表正常。先完成支付。队列已经清空。\n重\n启worker，进程');
    for (const word of ['支付队列', '重启', 'worker进程']) expect([word, find(word)]).toEqual([word, []]);
    // The archive's own clause mark can also occur in the text, such as an icon in terminal output.
    write('好'.repeat(400) + '权重，启用\ue000缓存\x1f' + '好'.repeat(400) + '\ue000重启');
    expect(find('重启')[0].excerpt).toBe('好'.repeat(179) + '\ue000重启');
    expect(find('启用缓存')).toEqual([]);
  });

  it('opens an unspaced excerpt at the original match position', () => {
    write('好，'.repeat(400) + '重启服务器');
    expect(find('重启')[0].excerpt).toBe('好，'.repeat(90) + '重启服务器');
  });

  it('finds everything in events with the old index that it found before', () => {
    writeWithOldIndex(thai);
    for (const word of ['เซิร์ฟเวอร์', 'ทำไมเซิร์ฟเวอร์ค้าง']) expect([word, find(word).length]).toEqual([word, 1]);
    writeWithOldIndex('重启，然后观察');
    expect(find('重启')).toHaveLength(1);
  });

  it('finds a run-together Thai word in new events and in saved notes', () => {
    write(thai);
    expect(find('ทำไมเซิร์ฟเวอร์ค้าง')).toHaveLength(1);
    write('unrelated');
    const { id } = store.db.query('SELECT id FROM transcript_events').get() as { id: number };
    saveMetaObservation(store.db, { projects, text: thai, sourceEventIds: [id], sourceObservationIds: [] });
    expect(find('เซิร์ฟเวอร์')[0].metaObservation?.text).toBe(thai);
  });

  it('shows the indexed word in a long event even when a substring appears first', () => {
    write('deployment ' + 'x'.repeat(800) + ' deploy failed');
    const [hit] = searchArchivedEvents(store.db, { projects, query: 'deploy' });
    expect(hit.excerpt).toBe('x'.repeat(179) + ' deploy failed');
  });

  it('uses the original match position when folding accents or case changes the text', () => {
    write('x'.repeat(800) + ' Café reopened');
    const [hit] = searchArchivedEvents(store.db, { projects, query: 'cafe' });
    expect(hit.excerpt).toBe('x'.repeat(179) + ' Café reopened');

    // Lowercasing dotted I expands it to two code points.
    write('İ'.repeat(800) + ' canary failed');
    expect(search()[0].excerpt).toBe('İ'.repeat(179) + ' canary failed');
  });

  it('keeps offsets across NULs in tool output and uses the start for a tool-only hit', () => {
    const text = 'first\0' + 'x'.repeat(800) + ' canary failed';
    saveArchivedTurn(store.db, { ...turn, events: [{ role: 'tool_result', toolName: 'Read', text }] });
    store.db.run('PRAGMA query_only=ON');
    try {
      expect(search()[0].excerpt).toBe('x'.repeat(179) + ' canary failed');
      const [hit] = searchArchivedEvents(store.db, { projects, query: 'Read' });
      expect(hit.excerpt).toBe(text.slice(0, 640));
    } finally {
      store.db.run('PRAGMA query_only=OFF');
    }
  });

  it('starts and ends a search excerpt between characters, not inside an emoji', () => {
    // The excerpt opens 180 UTF-16 units before the match and runs for 640. Its start lands inside a rocket here.
    write('🚀'.repeat(100) + ' canary failed');
    expect(search()[0].excerpt).toBe('🚀'.repeat(89) + ' canary failed');
    // Here its end does.
    write('x'.repeat(200) + ' canary ' + '🚀'.repeat(400));
    expect(search()[0].excerpt).toBe('x'.repeat(179) + ' canary ' + '🚀'.repeat(226));
    write('x'.repeat(200) + ' canary ' + 'y'.repeat(800));
    expect(search()[0].excerpt).toBe('x'.repeat(179) + ' canary ' + 'y'.repeat(453));
  });

  it('replaces partial capture once, keeps IDs on retries and invalidates notes on corrections', () => {
    appendArchivedEvents(store.db, turn, 'prompt', [{ role: 'user', text: 'ship it' }]);
    expect(read().partial).toBe(true);
    write();
    const id = search()[0].eventId;
    const note = saveMetaObservation(store.db, {
      projects: ['demo'], text: 'Rollout blocker', sourceEventIds: [id], sourceObservationIds: [],
    });
    write();
    appendArchivedEvents(store.db, turn, 'reply', [{ role: 'assistant', text: 'late arrival' }]);
    expect(read()).toMatchObject({ partial: false, events: [{ eventId: id }], metaObservations: [note] });
    expect(searchArchivedEvents(store.db, { projects, query: 'blocker' })[0].metaObservation).toEqual(note);
    write('new result');
    expect(read().events[0].eventId).toBeGreaterThan(id);
    expect(read().metaObservations).toEqual([]);
    expect(search()).toEqual([]);
  });

  for (const table of ['user_prompts', 'sdk_sessions']) {
    it('forgets payloads, terms and derived notes after erasing ' + table, () => {
      write();
      saveMetaObservation(store.db, {
        projects: ['demo'], text: 'blocker', sourceEventIds: [search()[0].eventId], sourceObservationIds: [],
      });
      store.db.run('DELETE FROM ' + table);
      appendArchivedEvents(store.db, { ...turn, requireLivePrompt: true }, 'reply', [{ role: 'assistant', text: 'late' }]);
      for (const name of ['transcript_events', 'transcript_event_fts', 'transcript_meta', 'transcript_meta_events']) {
        expect(store.db.query('SELECT * FROM ' + name).all()).toEqual([]);
      }
      expect(search()).toEqual([]);
    });
  }
});
