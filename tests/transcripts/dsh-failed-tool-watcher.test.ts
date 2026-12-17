import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { SessionStore } from "../../src/services/sqlite/SessionStore.js";
import { SessionManager } from "../../src/services/worker/SessionManager.js";
import { setIngestContext } from "../../src/services/worker/http/shared.js";
import { TranscriptWatcher } from "../../src/services/transcripts/watcher.js";
import { extractObservationFileEvidence } from "../../src/services/worker/agents/ResponseProcessor.js";
import type { TranscriptSchema, WatchTarget } from "../../src/services/transcripts/types.js";
import { removeTempDir } from "../helpers/temp-dir.js";

const schema = JSON.parse(readFileSync(new URL("../../dsh/transcript-schema.json", import.meta.url), "utf8")) as TranscriptSchema;

async function runDshTranscript(events: unknown[], customSchema: TranscriptSchema = schema) {
  const root = mkdtempSync(join(tmpdir(), "cm-dsh-failed-tool-"));
  const store = new SessionStore(join(root, "memory.db"), { syncOpsEnabled: false });
  const id = "session-dsh-failed-tool";
  const sessionDbId = store.createSDKSession(id, "owned-project", "Update file.", undefined, "dsh");
  store.saveUserPrompt(id, 1, "Update file.", sessionDbId);
  const dbManager = { getSessionStore: () => store, getSessionById: (key: number) => store.getSessionById(key) };
  const sessionManager = new SessionManager(dbManager as never);
  setIngestContext({
    sessionManager,
    dbManager: dbManager as never,
    eventBroadcaster: { broadcastObservationQueued: () => {} } as never,
    ensureGeneratorRunning: async () => {},
  });
  const file = join(root, "session.jsonl.zstd");
  const watch: WatchTarget = { name: "dsh", path: file, schema: customSchema };
  const watcher = new TranscriptWatcher({ version: 1, watches: [] }, join(root, "state.json"));
  const lines = [{ type: "session", id, cwd: root, createdAt: Date.now() }, ...events];
  writeFileSync(file, zstdCompressSync(Buffer.from(lines.map(e => JSON.stringify(e)).join("\n") + "\n")));
  try {
    await (watcher as any).addTailer(file, watch, customSchema);
    await (watcher as any).tailers.get(file).readTask;
    const message = sessionManager.getMessageBuffer().claimNextMatching(sessionDbId, () => true);
    const toolUse = store.db.query("SELECT tool_name, tool_response FROM tool_uses WHERE content_session_id = ?").get(id) as
      | { tool_name: string; tool_response: string }
      | null;
    return { message, toolUse };
  } finally {
    watcher.stop();
    sessionManager.discardBufferedWork(sessionDbId);
    store.close();
    await removeTempDir(root);
  }
}

describe("DSH transcript watcher failed tool qualification", () => {
  it("canonicalizes real DSH lowercase write, structures validationIssues, strips private blocks, and excludes failed writes from file evidence", async () => {
    const { message, toolUse } = await runDshTranscript([
      { type: "tool/call", data: { callId: "call-1", name: "write", arguments: { file_path: "src/app.ts", content: "x" } } },
      {
        type: "tool/result",
        data: {
          message: {
            role: "tool",
            toolCallId: "call-1",
            isError: true,
            content: [{ type: "text", text: 'Error: invalid arguments: file_path must be a non-empty string <private>secret</private>' }],
          },
        },
      },
    ]);
    expect(message).not.toBeNull();
    expect(message!.tool_name).toBe("Write");
    expect(extractObservationFileEvidence([message!]).files_modified).toEqual([]);
    const parsed = JSON.parse(message!.tool_response!);
    expect(parsed).toEqual({
      is_error: true,
      error: "Error: invalid arguments: file_path must be a non-empty string",
      validationIssues: [{ path: "file_path", message: "Expected non-empty string" }],
    });
    expect(toolUse?.tool_response).not.toContain("secret");
    expect(JSON.parse(toolUse!.tool_response)).toEqual(parsed);
  });

  it("omits validationIssues for unrecognized DSH errors and maps empty content arrays to empty string", async () => {
    const { message } = await runDshTranscript([
      { type: "tool/call", data: { callId: "call-2", name: "edit", arguments: { file_path: "src/app.ts" } } },
      { type: "tool/result", data: { message: { role: "tool", toolCallId: "call-2", isError: true, content: [{ type: "text", text: "Permission denied" }] } } },
    ]);
    expect(message!.tool_name).toBe("Edit");
    expect(extractObservationFileEvidence([message!]).files_modified).toEqual([]);
    expect(JSON.parse(message!.tool_response!)).toEqual({ is_error: true, error: "Permission denied" });

    const empty = await runDshTranscript([
      { type: "tool/call", data: { callId: "call-empty", name: "read", arguments: { file_path: "src/app.ts" } } },
      { type: "tool/result", data: { message: { role: "tool", toolCallId: "call-empty", isError: true, content: [] } } },
    ]);
    expect(JSON.parse(empty.message!.tool_response!)).toEqual({ is_error: true, error: "" });
  });

  it("keeps successful lowercase DSH writes as file evidence and leaves legacy schemas without isError unchanged", async () => {
    const ok = await runDshTranscript([
      { type: "tool/call", data: { callId: "call-3", name: "write", arguments: { file_path: "src/app.ts" } } },
      { type: "tool/result", data: { message: { role: "tool", toolCallId: "call-3", isError: false, content: [{ type: "text", text: "ok" }] } } },
    ]);
    expect(ok.message!.tool_name).toBe("Write");
    expect(extractObservationFileEvidence([ok.message!]).files_modified).toEqual(["src/app.ts"]);

    const legacySchema: TranscriptSchema = structuredClone(schema);
    const toolResultEvent = legacySchema.events.find(e => e.name === "tool-result")!;
    delete toolResultEvent.fields!.isError;
    const legacy = await runDshTranscript([
      { type: "tool/call", data: { callId: "call-4", name: "read", arguments: { file_path: "src/a.ts" } } },
      { type: "tool/result", data: { message: { role: "tool", toolCallId: "call-4", isError: true, content: [{ type: "text", text: "err" }] } } },
    ], legacySchema);
    expect(legacy.message).not.toBeNull();
    expect(JSON.parse(legacy.message!.tool_response!)).toEqual([{ type: "text", text: "err" }]);
  });
});
