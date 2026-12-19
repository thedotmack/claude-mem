import { extractProjectKeysFromTags } from "./project-key.js";
import { normalizeAgentId, resolveAudienceReadScope } from "./provenance.js";
import type { ClaudeMemSqliteStore, ObservationRow } from "./sqlite-store.js";
import type {
  ClaudeMemPluginConfig,
  MemoryCandidateRequest,
  MemoryGetRequest,
  MemoryGetResult,
  MemoryHealth,
  MemoryProviderCapabilities,
  MemoryProviderHandle,
  MemoryProviderOpenParams,
  MemoryProviderRuntime,
  MemoryReference,
  MemorySearchHit,
  MemorySearchPage,
  MemorySearchRequest,
  MemoryStoreFieldRequirement,
  MemoryStoreRequest,
  MemoryStoreResult,
  OpenClawLogger,
} from "./types.js";

export const PROVIDER_ID = "openclaw-claude-mem";

const STORE_FIELDS: readonly MemoryStoreFieldRequirement[] = [
  {
    field: "title",
    required: false,
    description: "Short descriptive title for the observation.",
  },
  {
    field: "kind",
    required: false,
    description: "Observation category.",
    values: ["fact", "decision", "preference", "event", "commitment", "summary"],
  },
  {
    field: "subject",
    required: false,
    description: "Canonical entity, component, or topic this observation updates.",
  },
  {
    field: "tags",
    required: false,
    description: "Metadata tags including project:<host/owner/repo> and origin:<class>.",
  },
  {
    field: "excerpt",
    required: false,
    description: "Optional verbatim supporting quote.",
  },
  {
    field: "attribution",
    required: false,
    description: "Provenance attribution (owner, agent, system, untrusted).",
  },
];

const DEFAULT_MAX_RESULTS = 8;
const MAX_RESULTS_CAP = 50;

function sliceLines(text: string, from: number | undefined, lines: number | undefined) {
  const all = text.split("\n");
  const start = Math.max(1, Math.floor(from ?? 1));
  const count = lines === undefined ? all.length : Math.max(1, Math.floor(lines));
  const selected = all.slice(start - 1, start - 1 + count);
  const end = start - 1 + selected.length;
  const truncated = end < all.length;
  return {
    text: selected.join("\n"),
    from: start,
    lines: selected.length,
    truncated,
    ...(truncated ? { nextFrom: end + 1 } : {}),
  };
}

function truncateSafe(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  return `${text.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function toReference(providerId: string, row: Pick<ObservationRow, "id" | "revision">): MemoryReference {
  return {
    providerId,
    id: row.id,
    revision: String(row.revision),
  };
}

function toSearchHit(
  providerId: string,
  row: ObservationRow,
  score: number | undefined,
  recallMaxChars: number,
): MemorySearchHit {
  const ref = toReference(providerId, row);
  const label = row.title
    ? `${providerId}:${row.title} (${row.project_key ?? "global"})`
    : `${providerId}:${row.id}`;
  return {
    reference: ref,
    excerpt: truncateSafe(row.text, recallMaxChars),
    ...(score !== undefined ? { score } : {}),
    source: row.source,
    citations: [{ label, reference: ref }],
    automaticRecall: {
      eligible: row.quarantined === 0 && row.origin_class !== "untrusted" && row.superseded_by === null,
      ...(row.project_key ? { projectKeys: row.project_key.split(";") } : {}),
      ...(row.triggers ? { triggers: row.triggers } : {}),
      importance: row.importance,
    },
  };
}

export type ClaudeMemProviderRuntimeDeps = {
  providerId?: string;
  store: ClaudeMemSqliteStore;
  resolveConfig: () => ClaudeMemPluginConfig;
  logger?: OpenClawLogger;
};

export function createClaudeMemProviderRuntime(
  deps: ClaudeMemProviderRuntimeDeps,
): MemoryProviderRuntime {
  const providerId = deps.providerId ?? PROVIDER_ID;

  return {
    async open(params: MemoryProviderOpenParams) {
      const agentId = normalizeAgentId(params.agentId);
      if (!agentId) {
        return { provider: null, error: "agentId is required" };
      }
      if (params.cfg.memory?.search?.enabled === false) {
        return { provider: null, error: "Memory is disabled for this agent." };
      }

      const { context } = params;
      const scope = resolveAudienceReadScope(context.authority, agentId);
      let handleClosed = false;

      const assertCurrent = () => {
        if (handleClosed) {
          throw new Error(`${providerId}: provider handle is closed`);
        }
        context.assertCurrent();
        context.signal?.throwIfAborted();
      };

      const capabilities: MemoryProviderCapabilities = {
        sources: ["memory", "sessions"],
        pagination: true,
        candidates: ["trigger", "project"],
        projectFilter: true,
        store: true,
        storeFields: STORE_FIELDS,
      };

      const provider: MemoryProviderHandle = {
        capabilities,

        async search(request: MemorySearchRequest): Promise<MemorySearchPage> {
          assertCurrent();
          if (!scope.allowed) {
            return {
              hits: [],
              coverage: "complete",
              warning: `${providerId}: stored memories were not searched: ${scope.reason}`,
            };
          }

          const query = request.query.trim();
          if (!query) {
            return { hits: [], coverage: "complete" };
          }

          const cfg = deps.resolveConfig();
          const maxResults = Math.min(
            MAX_RESULTS_CAP,
            Math.max(1, Math.floor(request.maxResults ?? DEFAULT_MAX_RESULTS)),
          );
          const offset = request.cursor ? Math.max(0, Number.parseInt(request.cursor, 10) || 0) : 0;

          const conversationScope =
            scope.mode === "conversation"
              ? { sessionKey: scope.sessionKey, sessionId: scope.sessionId }
              : undefined;

          const { items, totalMatches } = deps.store.search({
            agentId,
            query,
            maxResults,
            minScore: request.minScore,
            offset,
            sources: request.sources,
            activeProjectKeys: request.activeProjectKeys,
            strictProjectIsolation: cfg.strictProjectIsolation,
            conversationScope,
            includeQuarantined: false,
          });

          assertCurrent();

          const hits = items.map((item) =>
            toSearchHit(providerId, item.row, item.score, cfg.recallMaxChars),
          );
          const nextOffset = offset + hits.length;
          return {
            hits,
            ...(nextOffset < totalMatches ? { nextCursor: String(nextOffset) } : {}),
            coverage: "complete",
          };
        },

        async get(request: MemoryGetRequest): Promise<MemoryGetResult> {
          assertCurrent();
          if (!scope.allowed) {
            throw new Error(`${providerId}: memory access denied: ${scope.reason}`);
          }
          if (request.reference.providerId !== providerId) {
            return { status: "not_found" };
          }
          const conversationScope =
            scope.mode === "conversation"
              ? { sessionKey: scope.sessionKey, sessionId: scope.sessionId }
              : undefined;

          const row = deps.store.getById({
            agentId,
            id: request.reference.id,
            conversationScope,
            includeQuarantined: scope.mode === "operator",
          });
          assertCurrent();
          if (!row) {
            return { status: "not_found" };
          }
          if (
            request.reference.revision !== undefined &&
            request.reference.revision !== String(row.revision)
          ) {
            return { status: "not_found" };
          }

          const ref = toReference(providerId, row);
          return {
            status: "ok",
            reference: ref,
            citations: [{ label: `${providerId}:${row.id}`, reference: ref }],
            ...sliceLines(row.text, request.from, request.lines),
          };
        },

        async candidates(request: MemoryCandidateRequest): Promise<MemorySearchPage> {
          assertCurrent();
          if (!scope.allowed) {
            return {
              hits: [],
              coverage: "complete",
              warning: `${providerId}: candidates unavailable: ${scope.reason}`,
            };
          }
          const cfg = deps.resolveConfig();
          const limit = Math.min(MAX_RESULTS_CAP, Math.max(1, Math.floor(request.limit ?? 10)));
          const conversationScope =
            scope.mode === "conversation"
              ? { sessionKey: scope.sessionKey, sessionId: scope.sessionId }
              : undefined;

          const rows = deps.store.candidates({
            agentId,
            kind: request.kind,
            limit,
            activeProjectKeys: request.activeProjectKeys,
            conversationScope,
          });
          assertCurrent();
          return {
            hits: rows.map((row) => toSearchHit(providerId, row, row.importance, cfg.recallMaxChars)),
            coverage: "complete",
          };
        },

        async store(request: MemoryStoreRequest): Promise<MemoryStoreResult> {
          assertCurrent();
          const text = request.text.trim();
          if (!text) {
            return { status: "rejected", reason: "empty_text" };
          }
          const cfg = deps.resolveConfig();
          if (text.length > cfg.captureMaxChars) {
            return {
              status: "rejected",
              reason: `text exceeds captureMaxChars (${cfg.captureMaxChars})`,
            };
          }
          if (context.authority.kind === "session" && context.authority.sandboxed) {
            return {
              status: "rejected",
              reason: "sandboxed sessions cannot persist long-term memory",
            };
          }

          const projectKeys = extractProjectKeysFromTags(request.tags);
          const sessionKey =
            context.authority.kind === "session" ? context.authority.sessionKey : null;
          const sessionId =
            context.authority.kind === "session" ? (context.authority.sessionId ?? null) : null;

          const stored = deps.store.store({
            agentId,
            text,
            title: request.title,
            excerpt: request.excerpt,
            kind: request.kind ?? "fact",
            subject: request.subject,
            tags: request.tags,
            projectKey: projectKeys.length > 0 ? projectKeys.join(";") : null,
            source: request.origin === "flush" ? "sessions" : "memory",
            sessionKey,
            sessionId,
            attribution: request.attribution,
            quarantineUntrusted: cfg.quarantineUntrusted,
          });

          if (stored.status === "quarantined") {
            deps.logger?.warn(
              `${providerId}: quarantined observation ${stored.id} (${stored.reason})`,
            );
            return {
              status: "rejected",
              reason: `quarantined:${stored.reason}`,
            };
          }

          return {
            status: "stored",
            reference: {
              providerId,
              id: stored.id,
              revision: String(stored.revision),
            },
          };
        },

        async refresh(): Promise<void> {
          assertCurrent();
        },

        async health(): Promise<MemoryHealth> {
          assertCurrent();
          if (!deps.store.isOpen()) {
            return {
              status: "unavailable",
              message: "Claude-Mem SQLite store is closed.",
              details: { backend: "sqlite-fts5", dbPath: deps.store.dbPath },
            };
          }
          const stats = deps.store.stats(agentId);
          return {
            status: "ready",
            details: {
              backend: "sqlite-fts5",
              dbPath: deps.store.dbPath,
              ...(scope.allowed ? stats : {}),
            },
          };
        },

        async close(): Promise<void> {
          handleClosed = true;
        },
      };

      return { provider };
    },
  };
}
