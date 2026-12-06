/**
 * Observation facts are indexed as one Chroma document per fact by default.
 * Fact mode lets an install trade search granularity for a much smaller index
 * (#6818): `joined` embeds every fact of one observation together, `off` skips
 * them. Both paths go through ChromaSync.formatObservationDocs, so these tests
 * drive the live sync entrypoint and inspect the documents it writes.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChromaSync } from '../../../src/services/sync/ChromaSync.js';
import { ChromaSyncState } from '../../../src/services/sync/ChromaSyncState.js';

const project = 'fact-mode-project';
const observation = {
  type: 'discovery',
  title: 'Fact mode observation',
  subtitle: null,
  facts: ['First fact.', 'Second fact.'],
  narrative: 'Narrative body.',
  concepts: [],
  files_read: [],
  files_modified: [],
};

let dataDir: string;
let priorDataDir: string | undefined;
let priorFactMode: string | undefined;

beforeEach(() => {
  priorDataDir = process.env.CLAUDE_MEM_DATA_DIR;
  priorFactMode = process.env.CLAUDE_MEM_CHROMA_FACT_MODE;
  dataDir = mkdtempSync(join(tmpdir(), 'chroma-fact-mode-'));
  process.env.CLAUDE_MEM_DATA_DIR = dataDir;
  delete process.env.CLAUDE_MEM_CHROMA_FACT_MODE;
  ChromaSyncState.resetCacheForTests();
});

afterEach(() => {
  ChromaSyncState.resetCacheForTests();
  if (priorDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
  else process.env.CLAUDE_MEM_DATA_DIR = priorDataDir;
  if (priorFactMode === undefined) delete process.env.CLAUDE_MEM_CHROMA_FACT_MODE;
  else process.env.CLAUDE_MEM_CHROMA_FACT_MODE = priorFactMode;
  rmSync(dataDir, { recursive: true, force: true });
});

async function syncObservation(): Promise<Array<{ id: string; document: string; metadata: Record<string, unknown> }>> {
  const written: Array<{ id: string; document: string; metadata: Record<string, unknown> }> = [];
  const sync = new ChromaSync(project) as ChromaSync & {
    addDocuments: (documents: typeof written) => Promise<number>;
  };
  sync.addDocuments = async documents => {
    written.push(...documents);
    return documents.length;
  };

  await sync.syncObservation(1, 'mem-1', project, observation, 1, 1_700_000_000_001, 'claude');
  return written;
}

describe('ChromaSync observation fact mode', () => {
  it('embeds all facts of an observation as one document when fact mode is joined (#6818)', async () => {
    process.env.CLAUDE_MEM_CHROMA_FACT_MODE = 'joined';

    const written = await syncObservation();

    expect(written.map(document => document.id)).toEqual(['obs_1_narrative', 'obs_1_facts']);
    expect(written[1].document).toBe('First fact.\nSecond fact.');
    expect(written[1].metadata).toMatchObject({
      sqlite_id: 1,
      doc_type: 'observation',
      field_type: 'fact',
      fact_count: 2,
    });
    expect(written.some(document => document.id.startsWith('obs_1_fact_'))).toBe(false);
  });

  it('skips fact documents when fact mode is off (#6818)', async () => {
    process.env.CLAUDE_MEM_CHROMA_FACT_MODE = 'off';

    const written = await syncObservation();

    expect(written.map(document => document.id)).toEqual(['obs_1_narrative']);
    expect(written.some(document => document.metadata.field_type === 'fact')).toBe(false);
  });

  it('keeps one document per fact when fact mode is absent or separate', async () => {
    const defaultWritten = await syncObservation();
    process.env.CLAUDE_MEM_CHROMA_FACT_MODE = 'separate';
    const separateWritten = await syncObservation();

    for (const written of [defaultWritten, separateWritten]) {
      expect(written.map(document => document.id)).toEqual([
        'obs_1_narrative',
        'obs_1_fact_0',
        'obs_1_fact_1',
      ]);
      expect(written[1].document).toBe('First fact.');
      expect(written[1].metadata).toMatchObject({ field_type: 'fact', fact_index: 0 });
    }
  });
});
