import os from "node:os";
import path from "node:path";
import { createClaudeMemProviderRuntime, PROVIDER_ID } from "./provider-runtime.js";
import { createSessionEndDrainHandler, SESSION_END_DRAIN_BUDGET_MS } from "./session-drain.js";
import { ClaudeMemSqliteStore } from "./sqlite-store.js";
import type {
  ClaudeMemPluginConfig,
  OpenClawPluginApi,
  PluginHookSessionContext,
} from "./types.js";

export * from "./types.js";
export * from "./project-key.js";
export * from "./provenance.js";
export * from "./supersede.js";
export * from "./sqlite-store.js";
export * from "./provider-runtime.js";
export * from "./session-drain.js";

export function resolvePluginConfig(
  raw: Record<string, unknown> | undefined,
  resolvePath?: (input: string) => string,
): ClaudeMemPluginConfig {
  const defaultDb = path.join(os.homedir(), ".openclaw", "memory", "claude-mem.sqlite");
  const rawDbPath = typeof raw?.dbPath === "string" && raw.dbPath.trim() ? raw.dbPath.trim() : defaultDb;
  const dbPath =
    rawDbPath === ":memory:"
      ? ":memory:"
      : resolvePath
        ? resolvePath(rawDbPath)
        : rawDbPath.startsWith("~/")
          ? path.join(os.homedir(), rawDbPath.slice(2))
          : rawDbPath;

  const rawBudget =
    typeof raw?.sessionEndDrainBudgetMs === "number" && Number.isFinite(raw.sessionEndDrainBudgetMs)
      ? Math.floor(raw.sessionEndDrainBudgetMs)
      : SESSION_END_DRAIN_BUDGET_MS;

  return {
    dbPath,
    autoCapture: raw?.autoCapture !== false,
    autoRecall: raw?.autoRecall !== false,
    strictProjectIsolation: raw?.strictProjectIsolation !== false,
    quarantineUntrusted: raw?.quarantineUntrusted !== false,
    sessionEndDrainBudgetMs: Math.min(SESSION_END_DRAIN_BUDGET_MS, Math.max(100, rawBudget)),
    captureMaxChars:
      typeof raw?.captureMaxChars === "number" && raw.captureMaxChars >= 100
        ? Math.min(65536, Math.floor(raw.captureMaxChars))
        : 4000,
    recallMaxChars:
      typeof raw?.recallMaxChars === "number" && raw.recallMaxChars >= 100
        ? Math.min(16384, Math.floor(raw.recallMaxChars))
        : 1200,
  };
}

const openclawClaudeMemPlugin = {
  id: PROVIDER_ID,
  name: "Claude-Mem Memory",
  description:
    "Local SQLite FTS5 memory provider compatible with Claude-Mem, featuring provenance quarantine, Git projectKey isolation, preference superseding, and bounded 2s session_end drain.",
  kind: "memory" as const,

  register(api: OpenClawPluginApi) {
    const config = resolvePluginConfig(api.pluginConfig, api.resolvePath);
    const store = new ClaudeMemSqliteStore(config.dbPath);
    const resolveConfig = () => config;

    const providerRuntime = createClaudeMemProviderRuntime({
      providerId: PROVIDER_ID,
      store,
      resolveConfig,
      logger: api.logger,
    });

    api.registerMemoryCapability({
      providerRuntime,
      recallToolNames: ["memory_search", "memory_get"],
      deterministicRecallToolName: "memory_search",
      supportsPrivateTranscriptRecall: true,
    });

    const handleSessionEnd = createSessionEndDrainHandler({
      store,
      resolveConfig,
      logger: api.logger,
    });

    api.on?.("session_end", async (_event, ctx) => {
      return await handleSessionEnd(ctx as unknown as PluginHookSessionContext);
    });

    api.on?.("before_prompt_build", async (event, ctx) => {
      if (!config.autoRecall || !store.isOpen()) {
        return undefined;
      }
      const prompt = typeof event.prompt === "string" ? event.prompt.trim() : "";
      if (prompt.length < 5) {
        return undefined;
      }
      const agentId = typeof ctx.agentId === "string" ? ctx.agentId : "main";
      const activeProjectKeys = Array.isArray(ctx.activeProjectKeys)
        ? (ctx.activeProjectKeys as string[])
        : undefined;

      const { items } = store.search({
        agentId,
        query: prompt,
        maxResults: 3,
        minScore: 0.25,
        activeProjectKeys,
        strictProjectIsolation: config.strictProjectIsolation,
      });

      if (items.length === 0) {
        return undefined;
      }

      const lines = items.map(
        (item, idx) =>
          `${idx + 1}. [${item.row.kind}${item.row.project_key ? ` · ${item.row.project_key}` : ""}] ${item.row.text}`,
      );
      return {
        prependContext: `<recalled-memories provider="${PROVIDER_ID}">\n${lines.join("\n")}\n</recalled-memories>`,
      };
    });

    api.lifecycle?.onDispose?.(async () => {
      store.close();
    });

    api.logger.info(`${PROVIDER_ID}: registered (db: ${config.dbPath})`);
  },
};

export default openclawClaudeMemPlugin;
