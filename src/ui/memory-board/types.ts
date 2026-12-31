import type { UpdateCheckResult } from '../update-check-contract.js';

export type MemoryBoardSection = 'all' | 'observations' | 'summaries' | 'sessions';

export interface MemoryBoardWorkerStatus {
  online: boolean;
  version: string;
  provider: string;
  port: number;
  viewerUrl: string;
}

export interface MemoryBoardStats {
  observations: number | null;
  summaries: number | null;
  sessions: number | null;
  dbSizeBytes: number | null;
  backupConfigured: boolean | null;
}

export interface MemoryBoardDashboardErrors {
  worker?: string;
  stats?: string;
  projects?: string;
  observations?: string;
  summaries?: string;
  sessions?: string;
  search?: string;
  backupStatus?: string;
}

export interface MemoryBoardPagination {
  observationsHasMore: boolean;
  observationsNextCursor: string | null;
  observationsNextOffset: number;
  summariesHasMore: boolean;
  summariesNextCursor: string | null;
  summariesNextOffset: number;
  sessionsHasMore: boolean;
  sessionsNextOffset: number;
}

export interface MemoryBoardObservation {
  id: number;
  project: string;
  type: string;
  title: string;
  subtitle: string;
  narrative: string;
  facts: string[];
  factsOmittedCount: number;
  concepts: string[];
  platformSource: string;
  createdAt: string;
  createdAtEpoch: number;
}

export interface MemoryBoardSummary {
  id: number;
  project: string;
  request: string;
  investigated: string;
  learned: string;
  completed: string;
  nextSteps: string;
  notes: string;
  platformSource: string;
  createdAt: string;
  createdAtEpoch: number;
}

export interface MemoryBoardSession {
  contentSessionId: string;
  project: string;
  platformSource: string;
  title: string;
  firstPrompt: string;
  startedAtEpoch: number;
  itemCount: number;
}

export interface MemoryBoardDashboardData {
  worker: MemoryBoardWorkerStatus;
  stats: MemoryBoardStats;
  pagination: MemoryBoardPagination;
  errors: MemoryBoardDashboardErrors;
  projects: string[];
  observations: MemoryBoardObservation[];
  summaries: MemoryBoardSummary[];
  sessions: MemoryBoardSession[];
}

export interface MemoryBoardPageResult {
  section: Exclude<MemoryBoardSection, 'all'>;
  observations?: MemoryBoardObservation[];
  summaries?: MemoryBoardSummary[];
  sessions?: MemoryBoardSession[];
  hasMore: boolean;
  nextCursor: string | null;
  nextOffset: number;
  error?: string;
}

export interface MemoryBoardAddResult {
  ok: boolean;
  id?: number;
  skipped?: boolean;
  error?: string;
}

export interface MemoryBoardDeleteResult {
  ok: boolean;
  id?: number;
  error?: string;
}

export interface MemoryBoardBackupResult {
  ok: boolean;
  configured?: boolean;
  snapshot?: {
    name?: string;
    bytes?: number;
  };
  error?: string;
}

export type MemoryBoardUpdateCheckResult =
  | ({ ok: true } & UpdateCheckResult)
  | { ok: false; currentVersion?: string; error: string };
