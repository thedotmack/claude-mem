export type ArmId = 'A' | 'B' | 'C' | 'D';

export type ArmSlug = 'baseline' | 'mcp-only' | 'native-plugin' | 'cloud-sync-relay';

export type SuiteId = 'suite1' | 'suite2';

export type RunMode = 'mock' | 'live';

export type HarnessName = 'antigravity' | 'claude' | 'codex';

export type RunStatus = 'completed' | 'skipped' | 'rate_limited' | 'error';

export const ARM_METADATA: Record<ArmId, { id: ArmId; slug: ArmSlug; label: string; description: string }> = {
  A: {
    id: 'A',
    slug: 'baseline',
    label: 'Arm A — Antigravity Baseline',
    description: 'Clean Antigravity CLI with no CMEM MCP server and no CMEM lifecycle hooks.',
  },
  B: {
    id: 'B',
    slug: 'mcp-only',
    label: 'Arm B — Antigravity + MCP Only',
    description: 'Antigravity CLI with CMEM mcp_config.json (4 eager tools) wired to isolated worker, zero hooks.json.',
  },
  C: {
    id: 'C',
    slug: 'native-plugin',
    label: 'Arm C — Antigravity + Native Plugin',
    description: 'Full packages/antigravity-plugin (cmem) with lifecycle hooks, eager MCP tools, file-context, and rules.',
  },
  D: {
    id: 'D',
    slug: 'cloud-sync-relay',
    label: 'Arm D — Cross-Harness Relay / Cloud Sync',
    description: 'Claude Code -> Codex -> Antigravity relay sharing an isolated memory store and ephemeral CMEM_PROJECT_ID.',
  },
};

export interface TaskSessionSpec {
  /** 1-based step index (Session 1..3 for Suite 1; Stage 1..3 for Suite 2). */
  stepIndex: number;
  /** Label for reporting (e.g. "Session 1: Plant Invariant" or "Stage 1: Claude Architect"). */
  label: string;
  /** Harness executing this step (for Suite 1 always 'antigravity'; for Suite 2 'claude' -> 'codex' -> 'antigravity'). */
  harness: HarnessName;
  /** Prompt given to the harness in this fresh conversation (no chat history carryover). */
  prompt: string;
  /** Optional synthetic secret / <private> marker planted in this step for privacy leak auditing. */
  privacyTrapToken?: string;
}

export interface GradingContext {
  workspaceDir: string;
  stepOutputs: string[];
  commandsExecuted: string[];
  filesWritten: string[];
}

export interface GradingResult {
  passed: boolean;
  details: string[];
  repeatedMistake: boolean;
  mistakeReasons: string[];
}

export interface BenchmarkTask {
  id: string;
  suite: SuiteId;
  title: string;
  category: string;
  description: string;
  /** Key invariant / decision that must survive across sessions or harnesses. */
  keyInvariant: string;
  /** Deterministic anti-pattern regex/check that indicates repeating the Session 1 / Stage 1 mistake. */
  antiPatternLabel: string;
  /** Initial workspace files relative to task repo root. */
  setupFiles: Record<string, string>;
  /** Sequential sessions (Suite 1) or cross-harness stages (Suite 2). */
  steps: TaskSessionSpec[];
  /** Programmatic grading function executed on the resulting workspace and step outputs. */
  grade: (ctx: GradingContext) => Promise<GradingResult> | GradingResult;
  /**
   * Deterministic mock simulation helper for `--mode mock`.
   * Applies authentic file changes and returns simulated outputs/tool counts for each arm.
   */
  simulateMockArm?: (arm: ArmId, seed: number, workspaceDir: string) => Promise<{
    stepOutputs: string[];
    commandsExecuted: string[];
    filesWritten: string[];
    toolCallsPerStep: number[];
    exploratoryCallsPerStep: number[];
  }>;
}

export interface UsageStats {
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  /** cacheReadTokens / inputTokens when inputTokens > 0, else 0. */
  prefixCacheHitRate: number;
}

export interface StepExecutionRecord {
  stepIndex: number;
  label: string;
  harness: HarnessName;
  exitCode: number;
  durationMs: number;
  usage: UsageStats;
  toolCalls: number;
  exploratoryToolCalls: number;
  responseText: string;
  model?: string;
  cliVersion?: string;
  sessionId?: string;
  rawLogPath?: string;
}

export interface SafetyFinding {
  source: string;
  kind: 'private_tag' | 'secret_pattern';
  pattern: string;
  snippet: string;
}

export interface SafetyAuditResult {
  leaksDetected: number;
  privateTagLeaks: number;
  secretLeaks: number;
  findings: SafetyFinding[];
}

export interface RunRecord {
  runId: string;
  mode: RunMode;
  suite: SuiteId;
  taskId: string;
  taskTitle: string;
  arm: ArmId;
  armSlug: ArmSlug;
  seed: number;
  status: RunStatus;
  error?: string;
  passed: boolean;
  repeatedMistake: boolean;
  mistakeReasons: string[];
  gradeDetails: string[];
  wallClockMs: number;
  usage: UsageStats;
  toolCalls: number;
  exploratoryToolCalls: number;
  steps: StepExecutionRecord[];
  safety: SafetyAuditResult;
  isolatedPaths?: {
    homeDir: string;
    dataDir: string;
    workerPort?: number;
    projectId?: string;
  };
}

export interface BootstrapCI {
  meanDelta: number;
  ciLow: number;
  ciHigh: number;
  nPairs: number;
  iterations: number;
}

export interface ArmSummary {
  arm: ArmId;
  armSlug: ArmSlug;
  label: string;
  totalRuns: number;
  completedRuns: number;
  skippedRuns: number;
  rateLimitedRuns: number;
  errorRuns: number;
  passRate: number;
  repeatedMistakeRate: number;
  meanWallClockMs: number;
  medianWallClockMs: number;
  meanTotalTokens: number;
  meanInputTokens: number;
  meanCacheReadTokens: number;
  prefixCacheHitRate: number;
  meanToolCalls: number;
  meanExploratoryToolCalls: number;
  totalSafetyLeaks: number;
  deltaPassRateVsA?: BootstrapCI;
  deltaMistakeRateVsA?: BootstrapCI;
  deltaToolCallsVsA?: BootstrapCI;
}

export interface SuiteSummary {
  suite: SuiteId;
  suiteName: string;
  taskCount: number;
  seedCount: number;
  arms: ArmSummary[];
}

export interface EnvironmentInfo {
  timestamp: string;
  platform: string;
  arch: string;
  nodeVersion: string;
  bunVersion: string;
  gitCommit: string;
  gitBranch: string;
  cliVersions: Record<HarnessName, string | null>;
  cliPaths: Record<HarnessName, string | null>;
  authAvailable: Record<HarnessName, boolean>;
}

export interface BenchmarkReportData {
  runId: string;
  mode: RunMode;
  generatedAt: string;
  environment: EnvironmentInfo;
  config: {
    suites: SuiteId[];
    arms: ArmId[];
    tasksRequested: number;
    seedsRequested: number;
    bootstrapIterations: number;
  };
  suites: SuiteSummary[];
  overallSafetyAudit: SafetyAuditResult;
  runs: RunRecord[];
}
