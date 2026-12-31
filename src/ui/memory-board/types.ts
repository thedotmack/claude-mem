export interface MemoryBoardWorkerStatus {
  online: boolean;
  version: string;
  provider: string;
  port: number;
  viewerUrl: string;
}

export interface MemoryBoardStats {
  observations: number;
  summaries: number;
  sessions: number;
  dbSizeBytes: number;
  backupConfigured: boolean;
}

export interface MemoryBoardObservation {
  id: number;
  project: string;
  type: string;
  title: string;
  subtitle: string;
  narrative: string;
  facts: string[];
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
  projects: string[];
  observations: MemoryBoardObservation[];
  summaries: MemoryBoardSummary[];
  sessions: MemoryBoardSession[];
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
