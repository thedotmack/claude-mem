import { expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanOwnerPrompts } from '../../../src/services/prompt-import/index.js';
import { SetupScan } from '../../../src/services/prompt-import/setup-scan.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';

const NOW = Date.parse('2026-11-11T12:00:00Z');
const copied = 'Review the recorded changes and check the results against the original plan. Include the source of every request in the report and explain any differences between the two revisions.';
const owner = 'Check the release notes.';

for (const extension of ['json', 'jsonl']) {
  it('uses nested Gemini ' + extension + ' replies as authorship evidence and usage, never as owner tasks', async () => {
    const home = mkdtempSync(join(tmpdir(), 'gemini-child-'));
    const store = new SessionStore(':memory:', { syncOpsEnabled: false });
    try {
      const chats = join(home, '.gemini', 'tmp', 'app', 'chats');
      const children = join(chats, 'parent');
      mkdirSync(children, { recursive: true });
      const user = (id: string, text: string) => ({
        id, type: 'user', timestamp: new Date(NOW - 1000).toISOString(), content: [{ text }],
      });
      const reply = {
        id: 'answer', type: 'gemini', timestamp: new Date(NOW - 5000).toISOString(),
        content: [{ text: copied }], tokens: { total: 42 },
      };
      const header = { sessionId: 'child', kind: 'subagent' };
      const messages = [user('task', 'Delegated task'), reply];
      writeFileSync(join(children, 'child.' + extension), extension === 'json'
        ? JSON.stringify({ ...header, messages })
        : [header, ...messages].map(row => JSON.stringify(row)).join('\n'));
      writeFileSync(join(chats, 'session-parent.json'), JSON.stringify({
        sessionId: 'parent', kind: 'main', messages: [user('copied', copied), user('owner', owner)],
      }));
      const backup = join(children, 'backup.json');
      writeFileSync(backup, JSON.stringify({
        sessionId: 'backup', kind: 'main', messages: [{ ...reply, id: 'unrelated', tokens: { total: 900 } }],
      }));
      const old = new Date(NOW - 40 * 86400_000);
      utimesSync(backup, old, old);

      const options = { homeDirectory: home, agents: ['gemini-cli' as const], excludedProjects: '', resolveProject: () => 'app' };
      const result = await scanOwnerPrompts({ ...options, sinceEpochMs: NOW - 86400_000 });
      expect(result.agentWritten.map(prompt => prompt.text)).toEqual([copied]);
      expect(result.ownerPrompts.map(prompt => prompt.text)).toEqual([owner]);

      const scan = new SetupScan({ getStore: () => store, now: () => NOW, scanOptions: options });
      scan.start();
      const state = await scan.finished();
      expect(state.error).toBeNull();
      expect(state.usage).toMatchObject({ totalTokens: 42, coverage: 'partial' });
      expect(store.db.query('SELECT prompt_text FROM user_prompts').all()).toEqual([{ prompt_text: owner }]);
    } finally {
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
}
