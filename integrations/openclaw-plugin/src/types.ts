export type MemoryOriginClass = "owner" | "agent" | "untrusted" | "system";

export type MemoryAudience =
  | { kind: "owner-private"; agentId: string }
  | { kind: "conversation"; agentId: string; sessionKey: string; sessionId: string };

export type MemoryCallerAuthority =
  | { kind: "operator"; scopes: readonly string[]; connId?: string }
  | {
      kind: "session";
      sessionKey: string;
      sandboxed: boolean;
      sessionId?: string;
      audience?: MemoryAudience;
      resolveUserMessageExcerpt?: (excerpt: string) => string | undefined;
    }
  | { kind: "host"; operation: string };

export type MemoryCallerContext = {
  authority: MemoryCallerAuthority;
  assertCurrent(): void;
  signal?: AbortSignal;
};

export type MemoryReference = {
  providerId: string;
  id: string;
  revision?: string;
  fragment?: string;
};

export type MemoryCitation = {
  label: string;
  reference?: MemoryReference;
  url?: string;
  startLine?: number;
  endLine?: number;
};

export type MemorySearchHit = {
  reference: MemoryReference;
  excerpt: string;
  score?: number;
  source?: string;
  citations?: MemoryCitation[];
  automaticRecall?: {
    eligible: boolean;
    projectKeys?: readonly string[];
    triggers?: string;
    importance?: number;
  };
};

export type MemorySearchPage = {
  hits: MemorySearchHit[];
  nextCursor?: string;
  coverage?: "complete" | "partial";
  warning?: string;
};

export type MemorySearchRequest = {
  query: string;
  maxResults?: number;
  minScore?: number;
  cursor?: string;
  sources?: ("memory" | "sessions")[];
  lexicalOnly?: boolean;
  activeProjectKeys?: readonly string[];
};

export type MemoryGetRequest = {
  reference: MemoryReference;
  from?: number;
  lines?: number;
};

export type MemoryGetResult =
  | {
      status: "ok";
      reference: MemoryReference;
      text: string;
      citations?: MemoryCitation[];
      truncated?: boolean;
      from?: number;
      lines?: number;
      nextFrom?: number;
    }
  | { status: "not_found" };

export type MemoryHealth = {
  status: "ready" | "degraded" | "unavailable";
  message?: string;
  details?: Record<string, unknown>;
};

export type MemoryCandidateRequest = {
  kind: "trigger" | "project";
  limit?: number;
  activeProjectKeys?: readonly string[];
};

export type MemoryStoreFieldName =
  | "title"
  | "tags"
  | "excerpt"
  | "kind"
  | "subject"
  | "attribution";

export type MemoryStoreFieldRequirement = {
  field: MemoryStoreFieldName;
  required?: boolean;
  description?: string;
  values?: readonly string[];
};

export type MemoryStoreRequest = {
  text: string;
  title?: string;
  tags?: readonly string[];
  origin?: "tool" | "flush" | "capture";
  excerpt?: string;
  kind?: string;
  subject?: string;
  attribution?: string;
};

export type MemoryStoreResult =
  | { status: "stored"; reference: MemoryReference }
  | { status: "rejected"; reason: string };

export type MemoryProviderCapabilities = {
  sources: readonly ("memory" | "sessions")[];
  pagination: boolean;
  candidates: readonly ("trigger" | "project")[];
  projectFilter: boolean;
  store?: boolean;
  storeFields?: readonly MemoryStoreFieldRequirement[];
};

export type MemoryProviderHandle = {
  capabilities: MemoryProviderCapabilities;
  search(request: MemorySearchRequest): Promise<MemorySearchPage>;
  get(request: MemoryGetRequest): Promise<MemoryGetResult>;
  health(): Promise<MemoryHealth>;
  candidates?(request: MemoryCandidateRequest): Promise<MemorySearchPage>;
  refresh?(): Promise<void>;
  store?(request: MemoryStoreRequest): Promise<MemoryStoreResult>;
  close(): Promise<void>;
};

export type OpenClawConfig = Record<string, unknown> & {
  memory?: { search?: { enabled?: boolean } };
  plugins?: { slots?: { memory?: string } };
};

export type MemoryProviderOpenParams = {
  cfg: OpenClawConfig;
  agentId: string;
  context: MemoryCallerContext;
  purpose?: "default" | "status" | "cli";
};

export type MemoryProviderOpenResult = {
  provider: MemoryProviderHandle | null;
  error?: string;
};

export type MemoryProviderRuntime = {
  open(params: MemoryProviderOpenParams): Promise<MemoryProviderOpenResult>;
};

export type PluginHookEndedTranscriptReadOptions = {
  maxMessages: number;
  maxBytes: number;
};

export type PluginHookEndedTranscriptReadResult = {
  messages: readonly unknown[];
  totalMessages: number;
  truncated: boolean;
};

export type PluginHookEndedTranscript =
  | { available: false; reason: string }
  | {
      available: true;
      readTail(
        options: PluginHookEndedTranscriptReadOptions,
      ): Promise<PluginHookEndedTranscriptReadResult>;
    };

export type PluginHookSessionContext = {
  agentId?: string;
  sessionId: string;
  sessionKey?: string;
  activeProjectKeys?: readonly string[];
  endedTranscript?: PluginHookEndedTranscript;
  signal?: AbortSignal;
};

export type ClaudeMemPluginConfig = {
  dbPath: string;
  autoCapture: boolean;
  autoRecall: boolean;
  strictProjectIsolation: boolean;
  quarantineUntrusted: boolean;
  sessionEndDrainBudgetMs: number;
  captureMaxChars: number;
  recallMaxChars: number;
};

export type OpenClawLogger = {
  info(message: string): void;
  warn(message: string): void;
  debug?(message: string): void;
  error?(message: string): void;
};

export type OpenClawPluginApi = {
  id: string;
  config: OpenClawConfig;
  pluginConfig?: Record<string, unknown>;
  logger: OpenClawLogger;
  resolvePath?(input: string): string;
  runtime?: {
    config?: { current?(): OpenClawConfig };
  };
  lifecycle?: {
    onDispose?(fn: () => Promise<void> | void): void;
  };
  registerMemoryCapability(capability: {
    providerRuntime?: MemoryProviderRuntime;
    recallToolNames?: readonly string[];
    deterministicRecallToolName?: string;
    supportsPrivateTranscriptRecall?: boolean;
  }): void;
  registerTool?(
    factory: unknown,
    meta?: { name?: string; names?: readonly string[]; workspaceAccess?: string },
  ): void;
  on?(
    hookName: string,
    handler: (event: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<unknown> | unknown,
  ): void;
};
