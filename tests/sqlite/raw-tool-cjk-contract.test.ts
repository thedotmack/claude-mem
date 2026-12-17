import { expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { configureToolUseIndex, searchToolUses } from '../../src/services/sqlite/tool-use-search.js';
import { MemoryItemsRepository } from '../../src/storage/sqlite/memory-items.js';
import { ProjectsRepository } from '../../src/storage/sqlite/projects.js';

const cases = [
  ['Han', '修改了项目配置', '项目'],
  ['supplementary Han', '𠮷野家の記録', '𠮷野'],
  ['Japanese', '設定を変更しました', '変更'],
  ['supplementary Hiragana', 'prefix\u{1B100}\u{1B101}\u{1B102}suffix', '\u{1B101}'],
  ['supplementary Katakana', 'prefix\u{1B164}\u{1B165}\u{1B166}suffix', '\u{1B165}'],
  ['halfwidth Katakana', 'ﾒﾓﾘ設定', 'ﾒﾓﾘ'],
  ['Katakana extensions', 'アイヌㇰ語', 'ㇰ'],
  ['Korean', '설정을변경했습니다', '설정'],
  ['decomposed Hangul', '설정변경', '정'],
  ['Myanmar extended', '\uAA60\uAA61\uAA62\uAA63', '\uAA61\uAA62'],
  ['mixed decomposed Hangul', 'worker 설정변경', 'worker 정'],
  ['Thai', 'ทดสอบภาษาไทย', 'ภาษาไทย'],
  ['mixed separated terms', 'worker 修改了连接池配置', 'worker 连接池'],
  ['mixed case', 'API設定', 'api設定'],
  ['plus between keywords', '项目 配置', '项目+配置'],
  ['plus inside a longer run', '修改了项目配置文件', '项目+配置'],
  ['literal plus in text', '项目+配置', '项目+配置'],
  ['literal percent', '修改数据%池设置', '数据%池'],
  ['literal underscore', '修改数据_池设置', '数据_池'],
  ['literal backslash', '修改数据\\池设置', '数据\\池'],
  ['separate percent', '数据增长 50%', '数据 50%'],
] as const;

function fixture(text: string) {
  const store = new SessionStore(':memory:'); const server = new Database(':memory:');
  const observations = new SessionSearch(store.db);
  const memories = new MemoryItemsRepository(server); const projects = new ProjectsRepository(server);
  const project = projects.create({ name: 'app' }); const other = projects.create({ name: 'other' });
  for (const scope of ['app', 'other']) {
    const session = store.createSDKSession(scope, scope, 'fixture');
    store.ensureMemorySessionIdRegistered(session, scope);
    store.storeObservation(scope, scope, { type: 'discovery', title: 'record', subtitle: null, narrative: text,
      facts: [], concepts: [], files_read: [], files_modified: [] }, 1);
    store.upsertToolUse({ toolUseId: scope, contentSessionId: scope, project: scope, toolName: 'Read', toolResponse: text });
    memories.create({ projectId: scope === 'app' ? project.id : other.id, kind: 'manual', type: 'note', text });
  }
  configureToolUseIndex(store.db, true);
  const observation = (query: string) => observations.searchObservations(query, { project: 'app' }).length;
  const raw = (query: string) => searchToolUses(store.db, query, { project: 'app' });
  const serverMemory = (query: string) => memories.search(project.id, query).length;
  return {
    observation, raw, serverMemory,
    close() { store.close(); server.close(); },
    find(query: string) {
      return { observation: observation(query), raw: raw(query).toolUses.length, serverMemory: serverMemory(query) };
    },
  };
}

for (const [name, text, query] of cases) {
  it(`matches worker observation/raw and server SQLite memory for ${name}`, () => {
    const f = fixture(text);
    try {
      expect(f.find(query)).toEqual({ observation: 1, raw: 1, serverMemory: 1 });
    } finally { f.close(); }
  });
}

it.each(['정', '\uAA61\uAA62', '\u{1B101}', '\u{1B165}'])('keeps extended-script searches conjunctive for %s', term => {
  const f = fixture(`worker ${term}`);
  try {
    expect(f.find(`missing ${term}`)).toEqual({ observation: 0, raw: 0, serverMemory: 0 });
  } finally { f.close(); }
});

it.each([
  ['worker 修改了连接池配置', 'missing 连接池'],
  ['项目', '项目+配置'],
  ['配置', '项目+配置'],
  ['数据库连接池', '数据%池'],
  ['数据库连接池', '数据_池'],
  ['数据库池', '数据_池'],
  ['数据增长 50', '数据 50%'],
  ['数据 池', '数据 _ 池'],
  ['数据 池', '数据\\池'],
  ['数据 池', '数据_池'],
  ['数据 池', '数据%池'],
  ['数据 池 90%', '数据%池'],
  ['数据 池 field_name', '数据_池'],
])('requires every keyword and keeps wildcards literal in %s / %s', (text, query) => {
  const f = fixture(text);
  try {
    expect(f.find(query)).toEqual({ observation: 0, raw: 0, serverMemory: 0 });
  } finally { f.close(); }
});

it('counts distinct plus-separated keywords against each SQLite query budget', () => {
  const terms = Array.from({ length: 500 }, (_, i) => String.fromCodePoint(0x4e00 + i));
  const f = fixture(terms.join(' '));
  try {
    const query = (count: number) => terms.slice(0, count).join('+');
    expect(f.find(query(64) + '+' + query(64))).toEqual({ observation: 1, raw: 1, serverMemory: 1 });
    expect(() => f.serverMemory(query(65))).toThrow('64 distinct terms');
    expect(f.observation(query(500))).toBe(1);
    expect(f.raw(query(500)).toolUses).toHaveLength(1);
    expect(f.raw(query(500) + '+池').deep.status).toBe('invalid_query');
  } finally { f.close(); }
});
