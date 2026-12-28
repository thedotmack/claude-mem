import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';

export interface EvalDocument {
  key: string;
  project: string;
  title: string;
  subtitle?: string | null;
  narrative: string | null;
  facts?: string[];
  type?: string;
  filesRead?: string[];
  filesModified?: string[];
  createdAt: number;
}

export interface EvalQuery {
  key: string;
  project: string;
  text: string;
  relevant: string[];
  group: string;
}

export interface EvalDataset {
  docs: EvalDocument[];
  queries: EvalQuery[];
}

export interface EvalContext extends EvalDataset {
  store: SessionStore;
  search: SessionSearch;
  idByKey: ReadonlyMap<string, number>;
  docById: ReadonlyMap<number, EvalDocument>;
  cacheDir: string;
}

export type RankQuery = (query: EvalQuery) => number[] | Promise<number[]>;

/** Prepare an arm once on the shared SQLite corpus. Return observation IDs in rank order. */
export type EvalArm = (context: EvalContext) => Promise<RankQuery>;

export function openEvalContext(
  dataset: EvalDataset, cacheDir: string, dbPath = ':memory:', options: { sessionPerDocument?: boolean } = {},
): EvalContext {
  const store = new SessionStore(dbPath);
  try {
    const search = new SessionSearch(store.db);
    const idByKey = new Map<string, number>();
    const docById = new Map<number, EvalDocument>();
    const sessions = new Map<string, string>();
    dataset.docs.forEach((doc, index) => {
      // Content replay deduplication is scoped to a session. A captured shortlist
      // can contain distinct observations with identical text in one project.
      const sessionKey = options.sessionPerDocument ? String(index) : doc.project;
      let session = sessions.get(sessionKey);
      if (session === undefined) {
        const dbId = store.createSDKSession(`content-${sessionKey}`, doc.project, 'eval');
        session = `memory-${sessionKey}`;
        store.ensureMemorySessionIdRegistered(dbId, session);
        sessions.set(sessionKey, session);
      }
      if (idByKey.has(doc.key)) throw new Error(`Duplicate document key: ${doc.key}`);
      const { id } = store.storeObservation(session, doc.project, {
        type: doc.type ?? 'discovery', title: doc.title, subtitle: doc.subtitle ?? null,
        facts: doc.facts ?? [], narrative: doc.narrative,
        concepts: [], files_read: doc.filesRead ?? [], files_modified: doc.filesModified ?? [],
      }, index + 1, 0, doc.createdAt, undefined, { skipTitleDedup: true });
      idByKey.set(doc.key, id);
      docById.set(id, doc);
    });
    return { ...dataset, store, search, idByKey, docById, cacheDir };
  } catch (error) {
    store.close();
    throw error;
  }
}
