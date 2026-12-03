import { afterAll, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TranscriptWatcher } from '../../src/services/transcripts/watcher.js';
import type { TranscriptSchema, WatchTarget } from '../../src/services/transcripts/types.js';

const root = mkdtempSync(join(tmpdir(), 'cm-watcher-bom-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

interface Tailer { readTask: Promise<void> | null }
interface WatcherProbe {
  handleLine(line: string): Promise<void>;
  addTailer(path: string, watch: WatchTarget, schema: TranscriptSchema): Promise<void>;
  tailers: Map<string, Tailer>;
}

it('drops a leading UTF-8 BOM from the first transcript record', async () => {
  const path = join(root, 'bom.jsonl');
  const statePath = join(root, 'bom-state.json');
  const first = JSON.stringify({ type: 'user', text: 'hello' });
  const second = JSON.stringify({ type: 'assistant', text: 'hi' });
  writeFileSync(path, '\uFEFF' + first + '\n' + second + '\n');

  const schema: TranscriptSchema = { name: 'bom', events: [] };
  const watch = { name: 'bom', path, schema };
  const watcher = new TranscriptWatcher({ version: 1, watches: [watch] }, statePath);
  const probe = watcher as unknown as WatcherProbe;
  const lines: string[] = [];
  probe.handleLine = async line => { lines.push(line); };

  await probe.addTailer(path, watch, schema);
  const tailer = probe.tailers.get(path)!;
  await tailer.readTask;
  watcher.stop();
  await tailer.readTask;

  expect(lines).toEqual([first, second]);
});