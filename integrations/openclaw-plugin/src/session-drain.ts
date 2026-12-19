import { normalizeActiveProjectKeys } from "./project-key.js";
import { assessProvenance, looksLikePromptInjection } from "./provenance.js";
import { extractSlot } from "./supersede.js";
import type { ClaudeMemSqliteStore } from "./sqlite-store.js";
import type {
  ClaudeMemPluginConfig,
  OpenClawLogger,
  PluginHookSessionContext,
} from "./types.js";

export const SESSION_END_DRAIN_BUDGET_MS = 2_000;
const SOFT_RESERVE_MS = 250;
const MAX_TRANSCRIPT_MESSAGES = 40;
const MAX_TRANSCRIPT_BYTES = 64 * 1024;

type ExtractedMessage = {
  role: string;
  text: string;
  attribution?: string;
  networkTainted?: boolean;
};

function extractMessagesFromTranscript(rawMessages: readonly unknown[]): ExtractedMessage[] {
  const result: ExtractedMessage[] = [];
  for (const item of rawMessages) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const record = item as Record<string, unknown>;
    const role = typeof record.role === "string" ? record.role : "unknown";
    const attribution = typeof record.attribution === "string" ? record.attribution : undefined;
    const networkTainted = record.networkTainted === true || record.tainted === true;

    let text = "";
    if (typeof record.content === "string") {
      text = record.content;
    } else if (Array.isArray(record.content)) {
      text = record.content
        .map((block) => {
          if (block && typeof block === "object" && (block as Record<string, unknown>).type === "text") {
            const val = (block as Record<string, unknown>).text;
            return typeof val === "string" ? val : "";
          }
          return "";
        })
        .filter(Boolean)
        .join("\n");
    }

    const trimmed = text.trim();
    if (trimmed.length >= 10) {
      result.push({ role, text: trimmed, attribution, networkTainted });
    }
  }
  return result;
}

function isDurableCandidate(msg: ExtractedMessage): boolean {
  if (msg.role !== "user" && msg.role !== "assistant") {
    return false;
  }
  if (msg.networkTainted || looksLikePromptInjection(msg.text)) {
    return true;
  }
  return /\b(decided|chose|chosen|switched|migrated|standardized|prefer|always use|moved to|using|adopted|settled on|updated|changed to|runs on|deployed to)\b/i.test(
    msg.text,
  );
}

export type SessionDrainResult = {
  stored: number;
  quarantined: number;
  timedOut: boolean;
  elapsedMs: number;
};

export function createSessionEndDrainHandler(deps: {
  store: ClaudeMemSqliteStore;
  resolveConfig: () => ClaudeMemPluginConfig;
  logger?: OpenClawLogger;
}) {
  return async function handleSessionEnd(
    ctx: PluginHookSessionContext,
  ): Promise<SessionDrainResult> {
    const startMs = Date.now();
    const cfg = deps.resolveConfig();
    if (!cfg.autoCapture || !deps.store.isOpen()) {
      return { stored: 0, quarantined: 0, timedOut: false, elapsedMs: Date.now() - startMs };
    }

    const budgetMs = Math.min(SESSION_END_DRAIN_BUDGET_MS, Math.max(100, cfg.sessionEndDrainBudgetMs));
    const softDeadlineMs = startMs + Math.max(50, budgetMs - SOFT_RESERVE_MS);

    const transcript = ctx.endedTranscript;
    if (!transcript || !transcript.available) {
      return { stored: 0, quarantined: 0, timedOut: false, elapsedMs: Date.now() - startMs };
    }

    const remainingForRead = Math.max(25, softDeadlineMs - Date.now());
    let timedOut = false;

    const readPromise = transcript.readTail({
      maxMessages: MAX_TRANSCRIPT_MESSAGES,
      maxBytes: MAX_TRANSCRIPT_BYTES,
    });

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<null>((resolve) => {
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        resolve(null);
      }, remainingForRead);
    });

    let tailResult: { messages: readonly unknown[]; totalMessages: number; truncated: boolean } | null = null;
    try {
      tailResult = await Promise.race([readPromise, timeoutPromise]);
    } catch (error) {
      deps.logger?.warn(
        `openclaw-claude-mem: session_end transcript read failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { stored: 0, quarantined: 0, timedOut: false, elapsedMs: Date.now() - startMs };
    } finally {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
      }
    }

    if (!tailResult || timedOut || ctx.signal?.aborted) {
      return { stored: 0, quarantined: 0, timedOut: true, elapsedMs: Date.now() - startMs };
    }

    const agentId = ctx.agentId ?? "main";
    const activeProjectKeys = normalizeActiveProjectKeys(ctx.activeProjectKeys);
    const projectKey = activeProjectKeys.length > 0 ? activeProjectKeys.join(";") : null;
    const messages = extractMessagesFromTranscript(tailResult.messages);

    let stored = 0;
    let quarantined = 0;

    for (const msg of messages) {
      if (Date.now() >= softDeadlineMs || ctx.signal?.aborted) {
        timedOut = true;
        break;
      }
      if (!isDurableCandidate(msg)) {
        continue;
      }

      const originClass =
        msg.networkTainted
          ? "untrusted"
          : msg.role === "user"
            ? "owner"
            : "agent";

      const assessment = assessProvenance({
        text: msg.text,
        attribution: msg.attribution ?? originClass,
        originClass,
        networkTainted: msg.networkTainted,
        quarantineUntrusted: cfg.quarantineUntrusted,
      });

      const slot = extractSlot({ text: msg.text, projectKey });
      const res = deps.store.store({
        agentId,
        text: msg.text.slice(0, cfg.captureMaxChars),
        kind: slot?.topic === "style" ? "preference" : "decision",
        subject: slot?.subject,
        projectKey,
        source: "sessions",
        sessionId: ctx.sessionId,
        sessionKey: ctx.sessionKey,
        attribution: msg.attribution ?? originClass,
        originClass: assessment.originClass,
        networkTainted: assessment.networkTainted,
        quarantineUntrusted: cfg.quarantineUntrusted,
      });

      if (res.status === "quarantined") {
        quarantined++;
      } else {
        stored++;
      }
    }

    const elapsedMs = Date.now() - startMs;
    if (Date.now() < startMs + budgetMs - 20 && deps.store.isOpen()) {
      deps.store.recordSessionSummary({
        sessionId: ctx.sessionId,
        agentId,
        sessionKey: ctx.sessionKey,
        projectKey,
        summary: `Drained ${messages.length} messages: ${stored} stored, ${quarantined} quarantined.`,
        messageCount: messages.length,
        drainedMs: elapsedMs,
      });
    }

    return { stored, quarantined, timedOut, elapsedMs: Date.now() - startMs };
  };
}
