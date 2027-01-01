import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtemp, readFile, rm } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import claudeMemPlugin, { defaultWorkerPort, escapeDynamicTextForChannel, formatObservationMessage } from "./index.js";

async function waitFor(condition: () => boolean): Promise<void> {
  const deadline = performance.now() + 2000;
  while (!condition()) {
    assert.ok(performance.now() < deadline, "condition did not become true");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function unusedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

// The hook set depends on the host: 2026.2.9 predates before_prompt_build;
// 2026.2.17 through 2026.7.35 have both; 2026.8.1 on no longer know
// before_agent_start.
const CURRENT_OPENCLAW_HOST = "2026.11.2";
const LEGACY_OPENCLAW_HOST = "2026.2.9";
const BOTH_HOOKS_OPENCLAW_HOST = "2026.6.1";

// Pass null for a host that reports no version.
function createMockApi(pluginConfigOverride: Record<string, any> = {}, openClawHostVersion: string | null = CURRENT_OPENCLAW_HOST) {
  const logs: string[] = [];
  const sentMessages: Array<{ to: string; text: string; channel: string; opts?: any }> = [];

  let registeredService: any = null;
  const registeredCommands: Map<string, any> = new Map();
  const eventHandlers: Map<string, Function[]> = new Map();

  const api = {
    id: "claude-mem",
    name: "Claude-Mem (Persistent Memory)",
    version: "1.0.0",
    source: "/test/extensions/claude-mem/dist/index.js",
    config: {},
    pluginConfig: pluginConfigOverride,
    logger: {
      info: (message: string) => { logs.push(message); },
      warn: (message: string) => { logs.push(message); },
      error: (message: string) => { logs.push(message); },
      debug: (message: string) => { logs.push(message); },
    },
    registerService: (service: any) => {
      registeredService = service;
    },
    registerCommand: (command: any) => {
      registeredCommands.set(command.name, command);
    },
    on: (event: string, callback: Function) => {
      if (!eventHandlers.has(event)) {
        eventHandlers.set(event, []);
      }
      eventHandlers.get(event)!.push(callback);
    },
    runtime: {
      version: openClawHostVersion ?? undefined,
      channel: {
        telegram: {
          sendMessageTelegram: async (to: string, text: string) => {
            sentMessages.push({ to, text, channel: "telegram" });
          },
        },
        discord: {
          sendMessageDiscord: async (to: string, text: string) => {
            sentMessages.push({ to, text, channel: "discord" });
          },
        },
        signal: {
          sendMessageSignal: async (to: string, text: string) => {
            sentMessages.push({ to, text, channel: "signal" });
          },
        },
        slack: {
          sendMessageSlack: async (to: string, text: string) => {
            sentMessages.push({ to, text, channel: "slack" });
          },
        },
        whatsapp: {
          sendMessageWhatsApp: async (to: string, text: string, opts?: { verbose: boolean }) => {
            sentMessages.push({ to, text, channel: "whatsapp", opts });
          },
        },
        line: {
          sendMessageLine: async (to: string, text: string) => {
            sentMessages.push({ to, text, channel: "line" });
          },
        },
      },
    },
  };

  return {
    api: api as any,
    logs,
    sentMessages,
    getService: () => registeredService,
    getCommand: (name?: string) => {
      if (name) return registeredCommands.get(name);
      return registeredCommands.get("claude_mem_feed");
    },
    getEventHandlers: (event: string) => eventHandlers.get(event) || [],
    fireEvent: async (event: string, data: any, ctx: any = {}) => {
      const handlers = eventHandlers.get(event) || [];
      let lastResult: any;
      for (const handler of handlers) {
        lastResult = await handler(data, ctx);
      }
      return lastResult;
    },
  };
}

describe("worker request deadlines", () => {
  const realTimeout = AbortSignal.timeout;
  async function resetGateway() {
    const { api, fireEvent } = createMockApi();
    claudeMemPlugin(api);
    await fireEvent("gateway_start", {}, {});
  }
  beforeEach(async () => {
    await resetGateway();
    // Keep real HTTP and abort behavior, shortening only the deadline clock.
    AbortSignal.timeout = (ms: number) => realTimeout(Math.min(ms, 50));
  });
  afterEach(async () => {
    AbortSignal.timeout = realTimeout;
    await resetGateway();
  });

  async function stalledWorker(stage: "headers" | "body") {
    let requests = 0;
    let closed = 0;
    const server = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        requests++;
        res.on("close", () => { closed++; });
        if (stage === "body") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.write("{");
        }
      });
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    return {
      port: (server.address() as { port: number }).port,
      requests: () => requests,
      closed: () => closed,
      async close() {
        server.closeAllConnections();
        await new Promise<void>(resolve => server.close(() => resolve()));
      },
    };
  }

  async function bounded<T>(work: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([work, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("worker request never reached its deadline")), 1000);
      })]);
    } finally { clearTimeout(timer); }
  }

  // The legacy hook only inits the session; before_prompt_build inits and
  // fetches context concurrently.
  for (const [hook, hostVersion, expectedRequests] of [
    ["before_agent_start", LEGACY_OPENCLAW_HOST, 1],
    ["before_prompt_build", CURRENT_OPENCLAW_HOST, 2],
  ] as const) {
    for (const stage of ["headers", "body"] as const) {
      it(`releases ${hook} when the worker stalls its ${stage}`, async () => {
        const server = await stalledWorker(stage);
        const { api, fireEvent, logs } = createMockApi({ workerPort: server.port, workerHost: "127.0.0.1", syncMemoryFile: true }, hostVersion);
        claudeMemPlugin(api);
        const pending = fireEvent(hook, { prompt: "A public prompt" }, { sessionKey: "deadline", agentId: "main" });
        try {
          await bounded(pending);
          await waitFor(() => server.closed() === expectedRequests);
          assert.equal(server.requests(), expectedRequests);
          assert.ok(logs.some(line => line.includes("failed:")));
        } finally {
          await server.close();
          await pending;
        }
      });
    }
  }

  it("bounds fire-and-forget capture when the worker never sends headers", async () => {
    const server = await stalledWorker("headers");
    const { api, fireEvent, logs } = createMockApi({ workerPort: server.port, workerHost: "127.0.0.1" });
    claudeMemPlugin(api);
    try {
      await fireEvent("after_tool_call", { toolName: "read", params: { path: "file.txt" }, result: "done" }, { sessionKey: "capture-deadline" });
      await waitFor(() => logs.some(line => line.includes("failed:")));
      await waitFor(() => server.closed() === 1);
      assert.equal(server.requests(), 1);
    } finally { await server.close(); }
  });

  it("counts stalled successful bodies as consecutive breaker failures", async () => {
    const server = await stalledWorker("body");
    const { api, fireEvent, logs } = createMockApi({ workerPort: server.port, workerHost: "127.0.0.1" }, LEGACY_OPENCLAW_HOST);
    claudeMemPlugin(api);
    let pending: Promise<unknown> | undefined;
    try {
      for (let i = 0; i < 4; i++) {
        pending = fireEvent("before_agent_start", { prompt: `Prompt ${i}` }, { sessionKey: "body-deadline" });
        await bounded(pending);
      }
      assert.equal(server.requests(), 3);
      assert.ok(logs.some(line => line.includes("disabling requests")));
    } finally {
      await server.close();
      await pending;
    }
  });
});

describe("claudeMemPlugin", () => {
  it("registers the service without a transcript transform", () => {
    const { api, getService, getEventHandlers } = createMockApi();
    claudeMemPlugin(api);
    assert.equal(getService().id, "claude-mem-observation-feed");
    assert.equal(getEventHandlers("tool_result_persist").length, 0, "transcript transforms must not duplicate completed observations");
  });

  describe("service start", () => {
    for (const [label, config, message] of [
      ["feed not enabled", {}, "feed disabled"],
      ["enabled is false", { observationFeed: { enabled: false } }, "feed disabled"],
      ["channel is missing", { observationFeed: { enabled: true, to: "123" } }, "misconfigured"],
      ["to is missing", { observationFeed: { enabled: true, channel: "telegram" } }, "misconfigured"],
    ] as const) {
      it(`logs when ${label}`, async () => {
        const { api, logs, getService } = createMockApi(config);
        claudeMemPlugin(api);
        await getService().start({});
        assert.ok(logs.some((line) => line.includes(message)));
      });
    }
  });

  describe("service stop", () => {
    it("logs disconnection on stop", async () => {
      const { api, logs, getService } = createMockApi({});
      claudeMemPlugin(api);

      await getService().stop({});
      assert.ok(logs.some((l) => l.includes("feed stopped")));
    });
  });

  describe("command handler", () => {
    it("returns not configured when no feedConfig", async () => {
      const { api, getCommand } = createMockApi({});
      claudeMemPlugin(api);

      const result = await getCommand().handler({ args: "", channel: "telegram", isAuthorizedSender: true, commandBody: "/claude_mem_feed", config: {} });
      assert.ok(result.text.includes("not configured"));
    });

    it("returns status when no args", async () => {
      const { api, getCommand } = createMockApi({
        observationFeed: { enabled: true, channel: "telegram", to: "123" },
      });
      claudeMemPlugin(api);

      const result = await getCommand().handler({ args: "", channel: "telegram", isAuthorizedSender: true, commandBody: "/claude_mem_feed", config: {} });
      assert.ok(result.text.includes("Enabled: yes"));
      assert.ok(result.text.includes("Channel: telegram"));
      assert.ok(result.text.includes("Target: 123"));
      assert.ok(result.text.includes("Connection: disconnected"));
    });

  });
});

describe("Observation I/O event handlers", () => {
  let workerServer: Server;
  let workerPort: number;
  let receivedRequests: Array<{ method: string; url: string; body: any }> = [];

  function startWorkerMock(): Promise<number> {
    return new Promise((resolve) => {
      workerServer = createServer((req: IncomingMessage, res: ServerResponse) => {
        let body = "";
        req.on("data", (chunk) => { body += chunk.toString(); });
        req.on("end", () => {
          let parsedBody: any = null;
          try { parsedBody = JSON.parse(body); } catch {}

          receivedRequests.push({
            method: req.method || "GET",
            url: req.url || "/",
            body: parsedBody,
          });

          if (req.url === "/api/health") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ status: "ok" }));
            return;
          }

          if (req.url === "/api/sessions/init") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ sessionDbId: 1, promptNumber: 1, skipped: false }));
            return;
          }

          if (req.url === "/api/sessions/observations") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ status: "queued" }));
            return;
          }

          if (req.url === "/api/sessions/summarize") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ status: "queued" }));
            return;
          }

          if (req.url?.startsWith("/api/context/inject")) {
            res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("# Claude-Mem Context\n\n## Timeline\n- Session 1: Did some work");
            return;
          }

          // The worker answers these routes in the MCP tool shape.
          if (req.url?.startsWith("/api/search/observations")) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ content: [{ type: "text", text: "| #12 | Fix JWT refresh |" }] }));
            return;
          }

          if (req.url?.startsWith("/api/context/recent")) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ content: [{ type: "text", text: "## Session S4: Added token rotation" }] }));
            return;
          }

          if (req.url?.startsWith("/api/timeline/by-query")) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ content: [{ type: "text", text: "Anchor #12: Fix JWT refresh" }] }));
            return;
          }

          if (req.url === "/stream") {
            res.writeHead(200, {
              "Content-Type": "text/event-stream",
              "Cache-Control": "no-cache",
              Connection: "keep-alive",
            });
            return;
          }

          res.writeHead(404);
          res.end();
        });
      });
      workerServer.listen(0, () => {
        const address = workerServer.address();
        if (address && typeof address === "object") {
          resolve(address.port);
        }
      });
    });
  }

  beforeEach(async () => {
    receivedRequests = [];
    workerPort = await startWorkerMock();
  });

  afterEach(() => {
    workerServer?.close();
  });

  it("session_start sends session init to worker", async () => {
    const { api, logs, fireEvent } = createMockApi({ workerPort });
    claudeMemPlugin(api);

    await fireEvent("session_start", {
      sessionId: "test-session-1",
    }, { sessionKey: "agent-1" });

    const initRequests = receivedRequests.filter((r) => r.url === "/api/sessions/init");
    assert.equal(initRequests.length, 1, "should init once on session_start");
    const initRequest = initRequests[0];
    assert.ok(initRequest, "should send init request to worker");
    assert.equal(initRequest!.body.project, "openclaw");
    assert.ok(initRequest!.body.contentSessionId.startsWith("openclaw-agent-1-"));
    assert.ok(logs.some((l) => l.includes("Session initialized")));
  });

  it("a compaction in the middle of a turn starts no prompt of its own", async () => {
    const { api, fireEvent } = createMockApi({ workerPort });
    claudeMemPlugin(api);
    const ctx = { sessionKey: "compact-test" };
    const channel = { channelId: "compact-channel" };
    const prompt = "<private>Read the contract draft.</private>";

    await fireEvent("before_prompt_build", { currentUserMessage: prompt }, ctx);
    await fireEvent("after_compaction", { messageCount: 5, compactedCount: 3 }, { ...ctx, ...channel });
    await fireEvent("after_tool_call", { toolName: "Read", params: {}, result: "contract draft" }, channel);
    await waitFor(() => receivedRequests.some((r) => r.url === "/api/sessions/observations"));

    // The worker files the tool use under the last prompt it was sent, and that prompt decides whether it is private.
    const inits = receivedRequests.filter((r) => r.url === "/api/sessions/init");
    assert.deepEqual(inits.map((r) => r.body.prompt), [prompt]);
    assert.equal(
      receivedRequests.at(-1)!.body.contentSessionId,
      inits[0].body.contentSessionId,
      "a channel first seen in the compaction must lead to the same session",
    );
  });

  it("after_tool_call skips memory_ tools", async () => {
    const { api, fireEvent } = createMockApi({ workerPort });
    claudeMemPlugin(api);

    await fireEvent("after_tool_call", {
      toolName: "memory_search",
      params: {},
    }, {});

    await fireEvent("after_tool_call", { toolName: "Read", params: {}, result: "sentinel" }, {});
    await waitFor(() => receivedRequests.some((r) => r.body?.tool_response === "sentinel"));
    const observations = receivedRequests.filter((r) => r.url === "/api/sessions/observations");
    assert.equal(observations.length, 1, "should skip memory_ tools");
    assert.equal(observations[0].body.tool_name, "Read");
  });

  for (const [toolName, params, result] of [
    ["Bash", { command: "ls" }, { content: [{ type: "text", text: "x".repeat(2000) }] }],
    ["custom_tool", { owned: true }, "x".repeat(2000)],
  ] as const) {
    it(`after_tool_call truncates ${toolName} responses`, async () => {
      const { api, fireEvent } = createMockApi({ workerPort });
      claudeMemPlugin(api);
      await fireEvent("after_tool_call", { toolName, params, result }, { sessionKey: "long-result" });
      await waitFor(() => receivedRequests.some((r) => r.url === "/api/sessions/observations"));
      const request = receivedRequests.find((r) => r.url === "/api/sessions/observations")!;
      assert.equal(request.body.tool_response, "x".repeat(1000));
      assert.equal(request.body.tool_name, toolName);
      assert.deepEqual(request.body.tool_input, params);
    });
  }

  for (const [label, result, expected] of [
    ["a private span crossing the cap", `${"a".repeat(990)}<private>${"SECRET".repeat(20)}</private>tail`, `${"a".repeat(990)}tail`],
    ["half of an emoji at the cap", `${"a".repeat(999)}🚀 launched`, "a".repeat(999)],
    ["an unclosed private span", `${"a".repeat(990)}<private>${"SECRET".repeat(20)}`, "a".repeat(990)],
    ["nested private spans", "before<private>SECRET<private>INNER</private>SECRET</private>after", "beforeafter"],
    ["private content in text blocks", { content: [{ type: "text", text: "before<private>SECRET</private>after" }] }, "beforeafter"],
  ] as const) {
    it(`after_tool_call removes ${label} when truncating`, async () => {
      const { api, fireEvent } = createMockApi({ workerPort });
      claudeMemPlugin(api);
      await fireEvent("after_tool_call", { toolName: "read", result }, { sessionKey: "private-result" });
      await waitFor(() => receivedRequests.some((r) => r.url === "/api/sessions/observations"));
      const request = receivedRequests.find((r) => r.url === "/api/sessions/observations")!;
      assert.equal(request.body.tool_response, expected);
    });
  }

  it("after_tool_call keeps a failed call's error text", async () => {
    const { api, fireEvent } = createMockApi({ workerPort });
    claudeMemPlugin(api);
    await fireEvent("after_tool_call", {
      toolName: "read", params: { path: "/x" }, error: "ENOENT: no such file",
    }, { sessionKey: "failed-read" });
    await waitFor(() => receivedRequests.some((r) => r.url === "/api/sessions/observations"));
    const request = receivedRequests.find((r) => r.url === "/api/sessions/observations");
    assert.ok(request);
    assert.equal(request.body.tool_name, "Read");
    assert.equal(request.body.tool_response.is_error, true);
    assert.match(request.body.tool_response.error, /ENOENT: no such file/);
  });

  it("after_tool_call records a call from a host build that omits params", async () => {
    const { api, fireEvent } = createMockApi({ workerPort });
    claudeMemPlugin(api);
    await fireEvent("after_tool_call", { toolName: "read", result: "contents" }, { sessionKey: "no-params" });
    await waitFor(() => receivedRequests.some((r) => r.url === "/api/sessions/observations"));
    const request = receivedRequests.find((r) => r.url === "/api/sessions/observations");
    assert.ok(request);
    assert.deepEqual(request.body.tool_input, {});
    assert.equal(request.body.tool_response, "contents");
    assert.equal(Object.hasOwn(request.body, "tool_use_id"), false, "older hosts without a native ID must still capture normally");
  });

  it("agent_end sends summarize and complete to worker", async () => {
    const { api, fireEvent } = createMockApi({ workerPort });
    claudeMemPlugin(api);

    await fireEvent("session_start", { sessionId: "s1" }, { sessionKey: "summarize-test" });

    const turnEndedAt = Date.now();
    await fireEvent("agent_end", {
      messages: [
        { role: "user", content: "help me" },
        { role: "assistant", content: "Here is the solution..." },
      ],
    }, { sessionKey: "summarize-test" });

    const summarizeRequest = receivedRequests.find((r) => r.url === "/api/sessions/summarize");
    assert.ok(summarizeRequest, "should send summarize to worker");
    assert.equal(summarizeRequest!.body.last_assistant_message, "Here is the solution...");
    // The worker needs the turn's end to tell a private turn from the last public one.
    const sentAt = summarizeRequest!.body.enqueuedAtEpochMs;
    assert.ok(sentAt >= turnEndedAt && sentAt <= Date.now(), `enqueuedAtEpochMs: ${sentAt}`);
    assert.ok(summarizeRequest!.body.contentSessionId.startsWith("openclaw-summarize-test-"));

    const completeRequest = receivedRequests.find((r) => r.url === "/api/sessions/complete");
    assert.ok(!completeRequest, "should not send complete (worker self-completes)");
  });

  it("sends the workspace with the prompt, the tool call and the reply, so an excluded one is recognized", async () => {
    const { api, fireEvent } = createMockApi({ workerPort });
    claudeMemPlugin(api);
    const session = { sessionKey: "workspace-test" };
    const ctx = { ...session, workspaceDir: "/work/secret-client" };

    await fireEvent("before_prompt_build", { currentUserMessage: "Draft the memo" }, ctx);
    // OpenClaw's tool context has no workspaceDir.
    await fireEvent("after_tool_call", { toolName: "Read", params: {}, result: "memo" }, session);
    await fireEvent("agent_end", { messages: [{ role: "assistant", content: "Here is the memo." }] }, ctx);
    await waitFor(() => receivedRequests.some((r) => r.url === "/api/sessions/observations"));

    for (const url of ["/api/sessions/init", "/api/sessions/observations", "/api/sessions/summarize"]) {
      assert.equal(receivedRequests.find((r) => r.url === url)?.body.cwd, "/work/secret-client", url);
    }
  });

  it("agent_end never attaches a previous reply to a blocked turn", async () => {
    const { api, fireEvent } = createMockApi({ workerPort });
    claudeMemPlugin(api);
    const ctx = { sessionKey: "blocked-turn" };
    const history = [
      { role: "user", content: "Review this change" },
      { role: "assistant", content: "The tests pass" },
    ];
    await fireEvent("before_prompt_build", { currentUserMessage: "Review this change" }, ctx);
    await fireEvent("agent_end", { messages: history, success: true }, ctx);
    await fireEvent("before_prompt_build", { currentUserMessage: "Publish it" }, ctx);
    await fireEvent("agent_end", {
      success: false,
      messages: [...history, { role: "user", content: [{ type: "text", text: "Run blocked" }] }],
    }, ctx);

    const summaries = receivedRequests.filter((r) => r.url === "/api/sessions/summarize");
    assert.deepEqual(summaries.map((r) => r.body.last_assistant_message), ["The tests pass", ""]);
  });

  it("agent_end keeps the current reply even if the run later fails", async () => {
    const { api, fireEvent } = createMockApi({ workerPort });
    claudeMemPlugin(api);
    await fireEvent("agent_end", {
      success: false,
      messages: [
        { role: "user", content: "Check the build" },
        { role: "assistant", content: "Checking the build logs" },
        { role: "toolResult", content: "Build failed" },
      ],
    }, { sessionKey: "failed-turn" });

    const summary = receivedRequests.find((r) => r.url === "/api/sessions/summarize");
    assert.equal(summary?.body.last_assistant_message, "Checking the build logs");
  });

  it("agent_end extracts text from array content", async () => {
    const { api, fireEvent } = createMockApi({ workerPort });
    claudeMemPlugin(api);

    await fireEvent("session_start", { sessionId: "s1" }, { sessionKey: "array-content" });

    await fireEvent("agent_end", {
      messages: [
        {
          role: "assistant",
          content: [
            { type: "text", text: "First part" },
            { type: "text", text: "Second part" },
          ],
        },
      ],
    }, { sessionKey: "array-content" });

    const summarizeRequest = receivedRequests.find((r) => r.url === "/api/sessions/summarize");
    assert.ok(summarizeRequest, "should send summarize");
    assert.equal(summarizeRequest!.body.last_assistant_message, "First part\nSecond part");
  });

  it("uses custom project name from config", async () => {
    const { api, fireEvent } = createMockApi({ workerPort, project: "my-project" });
    claudeMemPlugin(api);

    await fireEvent("session_start", { sessionId: "s1" }, {});

    const initRequest = receivedRequests.find((r) => r.url === "/api/sessions/init");
    assert.ok(initRequest, "should send init");
    assert.equal(initRequest!.body.project, "my-project");
  });

  it("stamps platformSource openclaw on session init, observation and summarize posts", async () => {
    const { api, fireEvent } = createMockApi({ workerPort });
    claudeMemPlugin(api);

    await fireEvent("session_start", { sessionId: "s1" }, { sessionKey: "source-test" });
    await fireEvent("after_tool_call", {
      toolName: "Read",
      params: { file_path: "/src/index.ts" },
      result: { content: [{ type: "text", text: "contents" }] },
    }, { sessionKey: "source-test" });
    await fireEvent("agent_end", {
      messages: [{ role: "assistant", content: "done" }],
    }, { sessionKey: "source-test" });

    await waitFor(() => receivedRequests.some((r) => r.url === "/api/sessions/observations"));
    for (const url of ["/api/sessions/init", "/api/sessions/observations", "/api/sessions/summarize"]) {
      const request = receivedRequests.find((r) => r.url === url);
      assert.ok(request, `should send ${url}`);
      assert.equal(request!.body.platformSource, "openclaw", url);
    }
  });

  it("claude_mem_status command reports worker health", async () => {
    const { api, getCommand } = createMockApi({ workerPort });
    claudeMemPlugin(api);

    const statusCmd = getCommand("claude_mem_status");
    assert.ok(statusCmd, "status command should exist");

    const result = await statusCmd.handler({ args: "", channel: "telegram", isAuthorizedSender: true, commandBody: "/claude_mem_status", config: {} });
    assert.ok(result.text.includes("Status: ok"));
    assert.ok(result.text.includes(`Port: ${workerPort}`));
  });

  it("search, recent and timeline commands render the worker's text result", async () => {
    const { api, getCommand } = createMockApi({ workerPort });
    claudeMemPlugin(api);
    const ctx = (args: string) => ({ args, channel: "telegram", isAuthorizedSender: true, commandBody: "", config: {} });

    const search = await getCommand("claude-mem-search").handler(ctx("jwt"));
    assert.ok(search.includes("| #12 | Fix JWT refresh |"), search);
    assert.ok(!search.includes("No results found."), search);

    const recent = await getCommand("claude-mem-recent").handler(ctx(""));
    assert.ok(recent.includes("## Session S4: Added token rotation"), recent);

    const timeline = await getCommand("claude-mem-timeline").handler(ctx("jwt"));
    assert.ok(timeline.includes("Anchor #12: Fix JWT refresh"), timeline);
  });

  it("claude-mem-search keeps a one-word numeric query and reads a trailing number as the limit", async () => {
    const { api, getCommand } = createMockApi({ workerPort });
    claudeMemPlugin(api);
    const ctx = (args: string) => ({ args, channel: "telegram", isAuthorizedSender: true, commandBody: "", config: {} });
    const searched = () => receivedRequests.filter((r) => r.url.startsWith("/api/search/observations")).at(-1)!.url;

    const result = await getCommand("claude-mem-search").handler(ctx("4019"));
    assert.equal(searched(), "/api/search/observations?query=4019&limit=10");
    assert.ok(result.startsWith('Claude-Mem Search: "4019"'), result);

    await getCommand("claude-mem-search").handler(ctx("port 4019 3"));
    assert.equal(searched(), "/api/search/observations?query=port%204019&limit=3");
  });

  it("claude-mem-timeline binds a single trailing depth to depth_before and preserves numeric queries", async () => {
    const { api, getCommand } = createMockApi({ workerPort });
    claudeMemPlugin(api);
    const handler = getCommand("claude-mem-timeline").handler;
    const ctx = (args: string) => ({ args, channel: "telegram", isAuthorizedSender: true, commandBody: "", config: {} });
    const requested = () => receivedRequests.filter((r) => r.url.startsWith("/api/timeline/by-query")).at(-1)!.url;

    for (const [args, expectedQuery, expectedUrl] of [
      ["jwt", "jwt", "/api/timeline/by-query?query=jwt&depth_before=5&depth_after=5"],
      ["4019", "4019", "/api/timeline/by-query?query=4019&depth_before=5&depth_after=5"],
      ["jwt 10", "jwt", "/api/timeline/by-query?query=jwt&depth_before=10&depth_after=5"],
      ["fix auth 8", "fix auth", "/api/timeline/by-query?query=fix+auth&depth_before=8&depth_after=5"],
      ["4019 10", "4019", "/api/timeline/by-query?query=4019&depth_before=10&depth_after=5"],
      ["jwt 3 7", "jwt", "/api/timeline/by-query?query=jwt&depth_before=3&depth_after=7"],
      ["fix auth 3 7", "fix auth", "/api/timeline/by-query?query=fix+auth&depth_before=3&depth_after=7"],
    ] as const) {
      const result = await handler(ctx(args));
      assert.equal(requested(), expectedUrl, args);
      assert.ok(result.startsWith(`Claude-Mem Timeline: "${expectedQuery}"`), result);
    }
  });

  it("claude_mem_status reports unreachable when worker is down", async () => {
    const { api, getCommand } = createMockApi({ workerPort: await unusedPort() });
    claudeMemPlugin(api);

    const statusCmd = getCommand("claude_mem_status");
    const result = await statusCmd.handler({ args: "", channel: "telegram", isAuthorizedSender: true, commandBody: "/claude_mem_status", config: {} });
    assert.ok(result.text.includes("unreachable"));
  });

  it("reuses same contentSessionId for same sessionKey", async () => {
    const { api, fireEvent } = createMockApi({ workerPort });
    claudeMemPlugin(api);

    await fireEvent("session_start", { sessionId: "s1" }, { sessionKey: "reuse-test" });

    await fireEvent("after_tool_call", {
      toolName: "Read",
      params: { file_path: "/src/index.ts" },
      result: { content: [{ type: "text", text: "contents" }] },
    }, { sessionKey: "reuse-test" });

    const initRequest = receivedRequests.find((r) => r.url === "/api/sessions/init");
    await waitFor(() => receivedRequests.some((r) => r.url === "/api/sessions/observations"));
    const obsRequest = receivedRequests.find((r) => r.url === "/api/sessions/observations");
    assert.ok(initRequest && obsRequest, "both requests should exist");
    assert.equal(
      initRequest!.body.contentSessionId,
      obsRequest!.body.contentSessionId,
      "should reuse contentSessionId for same sessionKey"
    );
  });

  for (const [scenario, first, second] of [
    [
      "two agents",
      { agentId: "alice", sessionKey: "agent:alice:whatsapp:group:42" },
      { agentId: "bob", sessionKey: "agent:bob:whatsapp:group:42" },
    ],
    [
      "one agent on two accounts",
      { agentId: "main", sessionKey: "agent:main:telegram:personal:direct:42" },
      { agentId: "main", sessionKey: "agent:main:telegram:work:direct:42" },
    ],
  ] as const) {
    it(`keeps resumed sessions separate on a shared channel for ${scenario}`, async () => {
      const { api, fireEvent } = createMockApi({ workerPort, syncMemoryFile: false });
      claudeMemPlugin(api);

      // Existing sessions resume after a gateway restart without another session_start.
      await fireEvent("gateway_start", {});
      await fireEvent("before_prompt_build", { currentUserMessage: "first" }, { ...first, channelId: "42" });
      await fireEvent("before_prompt_build", { currentUserMessage: "second" }, { ...second, channelId: "42" });
      const initIds = () => receivedRequests.filter((r) => r.url === "/api/sessions/init").map((r) => r.body.contentSessionId);
      const [firstId, secondId] = initIds();
      assert.ok(firstId && secondId);
      assert.notEqual(firstId, secondId);

      await fireEvent("after_tool_call", { toolName: "Read", result: "first result" }, first);
      await fireEvent("agent_end", { messages: [] }, second);
      const observation = () => receivedRequests.find((r) => r.url === "/api/sessions/observations");
      await waitFor(() => Boolean(observation()));
      assert.equal(observation()!.body.contentSessionId, firstId);
      assert.equal(receivedRequests.find((r) => r.url === "/api/sessions/summarize")!.body.contentSessionId, secondId);

      await fireEvent("session_end", {}, first);
      await fireEvent("session_end", {}, { sessionKey: "unknown", channelId: "42" });
      await fireEvent("before_prompt_build", { currentUserMessage: "from the channel" }, { channelId: "42" });
      await fireEvent("before_prompt_build", { currentUserMessage: "continued" }, second);
      assert.deepEqual(initIds(), [firstId, secondId, secondId, secondId]);

      await fireEvent("session_end", {}, second);
      await fireEvent("before_prompt_build", { currentUserMessage: "from the released channel" }, { channelId: "42" });
      assert.notEqual(initIds().at(-1), secondId, "the released channel must not reopen a retired session");
    });
  }

  it("keeps two OpenClaw sessions on the same key separate when the old end arrives late", async () => {
    const { api, fireEvent } = createMockApi({ workerPort, syncMemoryFile: false });
    claudeMemPlugin(api);
    const route = { sessionKey: "agent:main:telegram:direct:42", channelId: "42" };
    const first = { ...route, sessionId: "old", workspaceDir: "/work/old" };
    const second = { ...route, sessionId: "new", workspaceDir: "/work/new" };
    await fireEvent("session_start", { sessionId: "old" }, route);
    await fireEvent("before_prompt_build", { currentUserMessage: "old task" }, first);
    await fireEvent("session_start", { sessionId: "new", resumedFrom: "old" }, route);
    await fireEvent("before_prompt_build", { currentUserMessage: "new task" }, second);
    const inits = receivedRequests.filter((r) => r.url === "/api/sessions/init").map((r) => r.body);
    assert.equal(inits.length, 4);
    assert.equal(inits[0].contentSessionId, inits[1].contentSessionId);
    assert.notEqual(inits[1].contentSessionId, inits[2].contentSessionId);
    assert.equal(inits[2].contentSessionId, inits[3].contentSessionId);
    assert.equal(inits[2].cwd, undefined);

    await fireEvent("agent_end", { messages: [] }, first);
    await fireEvent("session_end", { sessionId: "old" }, route);
    await fireEvent("after_tool_call", { toolName: "read", result: "new" }, route);
    await fireEvent("agent_end", { messages: [] }, { channelId: "42" });
    const observation = () => receivedRequests.find((r) => r.url === "/api/sessions/observations");
    await waitFor(() => Boolean(observation()));
    assert.equal(observation()!.body.contentSessionId, inits[3].contentSessionId);
    assert.equal(observation()!.body.cwd, "/work/new");
    const summaries = receivedRequests.filter((r) => r.url === "/api/sessions/summarize");
    assert.deepEqual(summaries.map((r) => r.body.contentSessionId), [inits[1].contentSessionId, inits[3].contentSessionId]);
  });

  it("reuses the worker session for a rebuilt native request after a gateway restart", async () => {
    const { api, fireEvent } = createMockApi({ workerPort, syncMemoryFile: false });
    claudeMemPlugin(api);
    const ctx = { sessionKey: "agent:main:main", sessionId: "conversation-a" };
    const prompt = { currentUserMessage: "continue", currentUserMessageId: "request-1" };
    await fireEvent("before_prompt_build", prompt, ctx);
    await fireEvent("gateway_start", {});
    await fireEvent("before_prompt_build", prompt, ctx);
    await fireEvent("before_prompt_build", prompt, { ...ctx, sessionId: "conversation-b" });
    const ids = receivedRequests.map((r) => r.body.contentSessionId);
    assert.equal(ids.length, 3);
    assert.equal(ids[0], ids[1]);
    assert.notEqual(ids[1], ids[2]);
  });

  it("keeps conversation and channel aliases connected on hosts without a session key", async () => {
    const { api, fireEvent } = createMockApi({ workerPort }, LEGACY_OPENCLAW_HOST);
    claudeMemPlugin(api);

    await fireEvent("message_received", { content: "hello" }, { conversationId: "thread", channelId: "42" });
    await fireEvent("before_agent_start", { prompt: "hello" }, { conversationId: "thread" });
    await fireEvent("agent_end", { messages: [] }, { channelId: "42" });
    assert.equal(receivedRequests.length, 2);
    assert.equal(receivedRequests[0].body.contentSessionId, receivedRequests[1].body.contentSessionId);
  });
});

describe("before_prompt_build context injection", () => {
  let workerServer: Server;
  let workerPort: number;
  let receivedRequests: Array<{ method: string; url: string; body: any }> = [];
  let contextResponse = "# Claude-Mem Context\n\n## Timeline\n- Session 1: Did some work";

  function startWorkerMock(): Promise<number> {
    return new Promise((resolve) => {
      workerServer = createServer((req: IncomingMessage, res: ServerResponse) => {
        let body = "";
        req.on("data", (chunk) => { body += chunk.toString(); });
        req.on("end", () => {
          let parsedBody: any = null;
          try { parsedBody = JSON.parse(body); } catch {}

          receivedRequests.push({
            method: req.method || "GET",
            url: req.url || "/",
            body: parsedBody,
          });

          if (req.url?.startsWith("/api/context/inject")) {
            res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
            res.end(contextResponse);
            return;
          }

          if (req.url === "/api/sessions/init") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ sessionDbId: 1, promptNumber: 1, skipped: false }));
            return;
          }

          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ status: "ok" }));
        });
      });
      workerServer.listen(0, () => {
        const address = workerServer.address();
        if (address && typeof address === "object") {
          resolve(address.port);
        }
      });
    });
  }

  beforeEach(async () => {
    receivedRequests = [];
    contextResponse = "# Claude-Mem Context\n\n## Timeline\n- Session 1: Did some work";
    workerPort = await startWorkerMock();
  });

  afterEach(async () => {
    workerServer?.close();
  });

  it("does not write MEMORY.md or fetch context during capture", async () => {
    const tmpDir = await mkdtemp(join(tmpdir(), "claude-mem-test-"));
    try {
      const { api, fireEvent } = createMockApi({ workerPort }, LEGACY_OPENCLAW_HOST);
      claudeMemPlugin(api);
      const ctx = { sessionKey: "tool-sync", workspaceDir: tmpDir };
      await fireEvent("before_agent_start", { prompt: "Help me write a function" }, ctx);
      await assert.rejects(readFile(join(tmpDir, "MEMORY.md"), "utf-8"), { code: "ENOENT" });
      await fireEvent("after_tool_call", {
        toolName: "Read", params: { file_path: "/src/app.ts" },
        result: { content: [{ type: "text", text: "file contents" }] },
      }, ctx);
      await waitFor(() => receivedRequests.some((r) => r.url === "/api/sessions/observations"));
      assert.equal(receivedRequests.filter((r) => r.url?.startsWith("/api/context/inject")).length, 0);
      await assert.rejects(readFile(join(tmpDir, "MEMORY.md"), "utf-8"), { code: "ENOENT" });
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("skips context injection when syncMemoryFile is false", async () => {
    const { api, fireEvent } = createMockApi({ workerPort, syncMemoryFile: false });
    claudeMemPlugin(api);

    const result = await fireEvent("before_prompt_build", {
      prompt: "Help me write a function",
      messages: [],
    }, { agentId: "main" });

    const contextRequest = receivedRequests.find((r) => r.url?.startsWith("/api/context/inject"));
    assert.ok(!contextRequest, "should not fetch context when injection disabled");
    assert.equal(result, undefined, "should return undefined when injection disabled");
  });

  it("injects context only for non-excluded agents", async () => {
    const { api, fireEvent } = createMockApi({ workerPort, syncMemoryFileExclude: ["snarf"] });
    claudeMemPlugin(api);
    const excluded = await fireEvent("before_prompt_build", { prompt: "Help me", messages: [] }, { agentId: "snarf" });
    assert.equal(excluded, undefined, "should return undefined for excluded agent");
    assert.ok(!receivedRequests.some((r) => r.url?.startsWith("/api/context/inject")));
    const included = await fireEvent("before_prompt_build", { prompt: "Help me", messages: [] }, { agentId: "main" });
    assert.ok(included?.appendSystemContext, "should inject context for non-excluded agent");
  });

  it("returns undefined when context is empty", async () => {
    contextResponse = "   ";
    const { api, logs, fireEvent } = createMockApi({ workerPort });
    claudeMemPlugin(api);

    const result = await fireEvent("before_prompt_build", {
      prompt: "Help me write a function",
      messages: [],
    }, { agentId: "main" });

    assert.equal(result, undefined, "should return undefined for empty context");
    assert.ok(!logs.some((l) => l.includes("Context injected")), "should not log injection for empty context");
  });

  it("uses custom project name in context inject URL", async () => {
    const { api, fireEvent } = createMockApi({ workerPort, project: "my-bot" });
    claudeMemPlugin(api);

    await fireEvent("before_prompt_build", {
      prompt: "Help me write a function",
      messages: [],
    }, { agentId: "main" });

    const contextRequest = receivedRequests.find((r) => r.url?.startsWith("/api/context/inject"));
    assert.ok(contextRequest, "should request context");
    assert.ok(contextRequest!.url!.includes("projects=my-bot"), "should use custom project name");
  });

  it("uses its own project context in each separately configured plugin instance", async () => {
    const first = createMockApi({ workerPort, project: "nemo-demo-a" });
    const second = createMockApi({ workerPort, project: "nemo-demo-b" });
    const prompt = { currentUserMessage: "", prompt: "Continue with the project" };
    const session = { sessionKey: "same-session-name", agentId: "main" };

    claudeMemPlugin(first.api);
    contextResponse = "Synthetic title A";
    assert.equal((await first.fireEvent("before_prompt_build", prompt, session))?.appendSystemContext, contextResponse);

    claudeMemPlugin(second.api);
    contextResponse = "Synthetic title B";
    assert.equal((await second.fireEvent("before_prompt_build", prompt, session))?.appendSystemContext, contextResponse);
    assert.equal((await first.fireEvent("before_prompt_build", prompt, session))?.appendSystemContext, "Synthetic title A");

    const requests = receivedRequests.filter(request => request.url?.startsWith("/api/context/inject?"));
    assert.deepEqual(requests.map(request => new URL(request.url!, "http://127.0.0.1").searchParams.get("projects")),
      ["nemo-demo-a,openclaw-main", "nemo-demo-b,openclaw-main"]);
  });

  it("includes agent-scoped project in context request", async () => {
    const { api, fireEvent } = createMockApi({ workerPort });
    claudeMemPlugin(api);

    await fireEvent("before_prompt_build", {
      prompt: "Help me",
      messages: [],
    }, { agentId: "debugger" });

    const contextRequest = receivedRequests.find((r) => r.url?.startsWith("/api/context/inject"));
    assert.ok(contextRequest, "should request context");
    const url = decodeURIComponent(contextRequest!.url!);
    assert.ok(url.includes("openclaw,openclaw-debugger"), "should include both base and agent-scoped projects");
  });

  for (const [hostVersion, registersLegacyHook] of [
    [CURRENT_OPENCLAW_HOST, false],
    ["2026.8.1", false],
    ["2026.8.1-beta.1", false],
    ["2026.7.35", true],
    [BOTH_HOOKS_OPENCLAW_HOST, true],
    ["2026.2.17", true],
    [LEGACY_OPENCLAW_HOST, true],
  ] as const) {
    it(`${registersLegacyHook ? "registers" : "does not register"} before_agent_start on OpenClaw ${hostVersion}`, () => {
      const { api, getEventHandlers } = createMockApi({ workerPort }, hostVersion);
      claudeMemPlugin(api);
      assert.equal(getEventHandlers("before_agent_start").length, registersLegacyHook ? 1 : 0);
      assert.equal(getEventHandlers("before_prompt_build").length, 1);
    });
  }

  // OpenClaw 2026.2.9 passes "unknown" as its runtime version.
  for (const hostVersion of ["unknown", null] as const) {
    it(`keeps before_agent_start when the host version is ${hostVersion === null ? "missing" : `"${hostVersion}"`}`, () => {
      const { api, logs, getEventHandlers } = createMockApi({ workerPort }, hostVersion);
      claudeMemPlugin(api);
      assert.equal(getEventHandlers("before_agent_start").length, 1);
      assert.equal(getEventHandlers("before_prompt_build").length, 1);
      assert.ok(logs.some((line) => line.includes("host version") && line.includes("unreadable")));
    });
  }

  // Hosts with both hooks hand before_prompt_build a prompt that can include
  // rebuilt history; the raw prompt comes from before_agent_start.
  for (const hostVersion of [BOTH_HOOKS_OPENCLAW_HOST, "unknown"] as const) {
    it(`records only before_agent_start's raw prompt on OpenClaw ${hostVersion}`, async () => {
      const { api, fireEvent } = createMockApi({ workerPort }, hostVersion);
      claudeMemPlugin(api);
      const ctx = { sessionKey: `both-hooks-${hostVersion}`, agentId: "main" };
      const injected = await fireEvent("before_prompt_build", { prompt: "[history] earlier turn\nFix the login bug", messages: [] }, ctx);
      await fireEvent("before_agent_start", { prompt: "Fix the login bug", messages: [] }, ctx);
      const initRequests = receivedRequests.filter((r) => r.url === "/api/sessions/init");
      assert.deepEqual(initRequests.map((r) => r.body.prompt), ["Fix the login bug"]);
      assert.ok(injected?.appendSystemContext, "context injection is unchanged");
    });
  }

  it("records before_prompt_build's explicit request even when before_agent_start is registered", async () => {
    const { api, fireEvent } = createMockApi({ workerPort }, BOTH_HOOKS_OPENCLAW_HOST);
    claudeMemPlugin(api);
    await fireEvent("before_prompt_build", {
      prompt: "[history]\nFix the login bug", currentUserMessage: "Fix the login bug", currentUserMessageId: "msg-7", messages: [],
    }, { sessionKey: "explicit-on-both", agentId: "main" });
    const initRequests = receivedRequests.filter((r) => r.url === "/api/sessions/init");
    assert.equal(initRequests.length, 1);
    assert.equal(initRequests[0].body.prompt, "Fix the login bug");
    assert.equal(initRequests[0].body.nativePromptId, "msg-7");
  });

  it("records the host's explicit request and its native ID as the session prompt", async () => {
    const { api, fireEvent } = createMockApi({ workerPort });
    claudeMemPlugin(api);
    await fireEvent("before_prompt_build", {
      prompt: "[history] earlier turn\nFix the login bug",
      currentUserMessage: "Fix the login bug",
      currentUserMessageId: "msg-42",
      messages: [],
    }, { sessionKey: "explicit-request", agentId: "main" });

    const initRequests = receivedRequests.filter((r) => r.url === "/api/sessions/init");
    assert.equal(initRequests.length, 1);
    assert.equal(initRequests[0].body.prompt, "Fix the login bug");
    assert.equal(initRequests[0].body.nativePromptId, "msg-42");
    assert.equal(initRequests[0].body.platformSource, "openclaw");
  });

  it("records distinct user message IDs for repeated text and skips rebuilds of either turn", async () => {
    const { api, fireEvent } = createMockApi({ workerPort, syncMemoryFile: false });
    claudeMemPlugin(api);
    const ctx = { sessionKey: "repeated-requests", agentId: "main" };
    for (const currentUserMessageId of ["A", "B", "A", "B"]) {
      await fireEvent("before_prompt_build", { currentUserMessage: "continue", currentUserMessageId }, ctx);
    }
    // A change to the request under the same ID must reach the worker's conflict check.
    await fireEvent("before_prompt_build", { currentUserMessage: "changed", currentUserMessageId: "A" }, ctx);
    const inits = receivedRequests.filter((r) => r.url === "/api/sessions/init");
    assert.deepEqual(inits.map((r) => [r.body.nativePromptId, r.body.prompt]), [
      ["A", "continue"], ["B", "continue"], ["A", "changed"],
    ]);
  });

  for (const legacyFirst of [false, true]) {
    it(`collapses the two prompt hooks in ${legacyFirst ? "legacy" : "explicit"}-first order without losing the next turn`, async () => {
      const { api, fireEvent } = createMockApi({ workerPort, syncMemoryFile: false }, BOTH_HOOKS_OPENCLAW_HOST);
      claudeMemPlugin(api);
      const ctx = { sessionKey: "both-hooks-same-text" };
      const legacy = () => fireEvent("before_agent_start", { prompt: "continue" }, ctx);
      for (const currentUserMessageId of ["A", "B"]) {
        if (legacyFirst) await legacy();
        await fireEvent("before_prompt_build", { currentUserMessage: "continue", currentUserMessageId }, ctx);
        if (!legacyFirst) await legacy();
      }
      const inits = receivedRequests.filter((r) => r.url === "/api/sessions/init");
      assert.deepEqual(inits.map((r) => r.body.nativePromptId), [legacyFirst ? undefined : "A", "B"]);
    });
  }

  for (const [label, event, expectedPrompt] of [
    ["no explicit request", { prompt: "Help me", messages: [] }, "Help me"],
    ["an ID the worker would refuse", { prompt: "Help me", currentUserMessage: "Help me", currentUserMessageId: "has space", messages: [] }, "Help me"],
  ] as const) {
    it(`records the prompt without a native ID for ${label}`, async () => {
      const { api, fireEvent } = createMockApi({ workerPort });
      claudeMemPlugin(api);
      const ctx = { sessionKey: `no-native-${label}` };
      await fireEvent("before_prompt_build", event, ctx);
      await fireEvent("before_prompt_build", { ...event, currentUserMessageId: "another invalid ID" }, ctx);
      const inits = receivedRequests.filter((r) => r.url === "/api/sessions/init");
      assert.equal(inits.length, 1);
      const [initRequest] = inits;
      assert.equal(initRequest.body.prompt, expectedPrompt);
      assert.equal(Object.hasOwn(initRequest.body, "nativePromptId"), false);
    });
  }

  // OpenClaw sends an explicit empty currentUserMessage for image-only input or
  // a continuation without a retained request; it must not fall back to history.
  for (const [label, currentUserMessage] of [["empty", ""], ["blank", "  \n"]] as const) {
    for (const hostVersion of [CURRENT_OPENCLAW_HOST, BOTH_HOOKS_OPENCLAW_HOST] as const) {
      it(`records no prompt when the explicit request is ${label} on OpenClaw ${hostVersion}, and still injects context`, async () => {
        const { api, fireEvent } = createMockApi({ workerPort }, hostVersion);
        claudeMemPlugin(api);
        const injected = await fireEvent("before_prompt_build", {
          prompt: "[history] earlier turn", currentUserMessage, currentUserMessageId: "msg-continuation", messages: [],
        }, { sessionKey: `no-text-${label}-${hostVersion}`, agentId: "main" });
        assert.equal(receivedRequests.filter((r) => r.url === "/api/sessions/init").length, 0);
        assert.ok(injected?.appendSystemContext, "context injection is unchanged");
      });
    }
  }

  for (const [label, config, agentId] of [
    ["injection is disabled", { syncMemoryFile: false }, "main"],
    ["the agent is excluded from injection", { syncMemoryFileExclude: ["snarf"] }, "snarf"],
  ] as const) {
    it(`still records the prompt when ${label}`, async () => {
      const { api, fireEvent } = createMockApi({ workerPort, ...config });
      claudeMemPlugin(api);
      const result = await fireEvent("before_prompt_build", { prompt: "Help me", messages: [] }, { sessionKey: `record-${agentId}`, agentId });
      assert.equal(result, undefined);
      assert.equal(receivedRequests.filter((r) => r.url === "/api/sessions/init").length, 1);
      assert.ok(!receivedRequests.some((r) => r.url?.startsWith("/api/context/inject")));
    });
  }
});

describe("SSE stream integration", () => {
  let server: Server;
  let serverPort: number;
  let serverResponses: ServerResponse[] = [];
  let services: any[] = [];

  function startSSEServer(): Promise<number> {
    return new Promise((resolve) => {
      server = createServer((req: IncomingMessage, res: ServerResponse) => {
        if (req.url !== "/stream") {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        serverResponses.push(res);
      });
      server.listen(0, () => {
        const address = server.address();
        if (address && typeof address === "object") {
          resolve(address.port);
        }
      });
    });
  }

  beforeEach(async () => {
    serverResponses = [];
    services = [];
    serverPort = await startSSEServer();
  });

  afterEach(async () => {
    for (const service of services) await service.stop({});
    for (const res of serverResponses) {
      try {
        res.end();
      } catch {}
    }
    server?.close();
  });

  it("connects to SSE stream and receives new_observation events", async () => {
    const { api, logs, sentMessages, getService } = createMockApi({
      workerPort: serverPort,
      observationFeed: { enabled: true, channel: "telegram", to: "12345" },
    });
    claudeMemPlugin(api);
    services.push(getService());

    await getService().start({});
    await waitFor(() => serverResponses.length === 1);

    assert.ok(logs.some((l) => l.includes("Connecting to SSE stream")));

    const observation = {
      type: "new_observation",
      observation: {
        id: 1,
        title: "Test Observation",
        subtitle: "Found something interesting",
        type: "discovery",
        project: "test",
        prompt_number: 1,
        narrative: "Discovery observations should keep routine feed messages compact.",
        facts: JSON.stringify(["Routine detail should not be shown"]),
        concepts: JSON.stringify(["compact-feed"]),
        created_at_epoch: Date.now(),
      },
      timestamp: Date.now(),
    };

    for (const res of serverResponses) {
      res.write(`data: ${JSON.stringify(observation)}\n\n`);
    }

    await waitFor(() => sentMessages.length === 1);

    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0].channel, "telegram");
    assert.equal(sentMessages[0].to, "12345");
    assert.ok(sentMessages[0].text.includes("Test Observation"));
    assert.ok(sentMessages[0].text.includes("Found something interesting"));
    assert.ok(!sentMessages[0].text.includes("Narrative"));
    assert.ok(!sentMessages[0].text.includes("Routine detail should not be shown"));
    assert.ok(!sentMessages[0].text.includes("compact-feed"));
    assert.ok(sentMessages[0].text.length <= 900);

  });

  function observationFrame(id: number, title: string, narrative: string): string {
    return `data: ${JSON.stringify({
      type: "new_observation",
      observation: { id, title, subtitle: null, type: "discovery", project: "test", prompt_number: 1, narrative, facts: "[]", concepts: "[]", created_at_epoch: Date.now() },
      timestamp: Date.now(),
    })}\n\n`;
  }
  const SSE_BUFFER_LIMIT = 1024 * 1024;

  it("delivers complete frames when one read pushes the buffer past the limit", async () => {
    const { api, sentMessages, getService } = createMockApi({
      workerPort: serverPort,
      observationFeed: { enabled: true, channel: "telegram", to: "12345" },
    });
    claudeMemPlugin(api);
    services.push(getService());
    await getService().start({});
    await waitFor(() => serverResponses.length === 1);

    const large = observationFrame(1, "Large observation", "x".repeat(SSE_BUFFER_LIMIT - 2000));
    assert.ok(large.length < SSE_BUFFER_LIMIT);
    const next = observationFrame(2, "Next observation", "y".repeat(4000));
    // The end of the large frame and all of the next one arrive together, so
    // the buffer passes the limit while it holds only complete frames.
    serverResponses[0].write(large.slice(0, -100));
    await new Promise((resolve) => setTimeout(resolve, 100));
    serverResponses[0].write(large.slice(-100) + next);

    await waitFor(() => sentMessages.length === 2);
    assert.ok(sentMessages[0].text.includes("Large observation"));
    assert.ok(sentMessages[1].text.includes("Next observation"));
  });

  it("drops an unfinished frame past the limit and keeps reading the stream", async () => {
    const { api, logs, sentMessages, getService } = createMockApi({
      workerPort: serverPort,
      observationFeed: { enabled: true, channel: "telegram", to: "12345" },
    });
    claudeMemPlugin(api);
    services.push(getService());
    await getService().start({});
    await waitFor(() => serverResponses.length === 1);

    serverResponses[0].write(`data: ${"x".repeat(SSE_BUFFER_LIMIT + 1)}`);
    await waitFor(() => logs.some((l) => l.includes("SSE buffer overflow")));
    serverResponses[0].write(`\n\n${observationFrame(3, "After overflow", "z")}`);

    await waitFor(() => sentMessages.length === 1);
    assert.ok(sentMessages[0].text.includes("After overflow"));
  });

  it("keeps important feed messages more complete", async () => {
    const { api, sentMessages, getService } = createMockApi({
      workerPort: serverPort,
      observationFeed: { enabled: true, channel: "telegram", to: "12345" },
    });
    claudeMemPlugin(api);
    services.push(getService());

    await getService().start({});
    await waitFor(() => serverResponses.length === 1);

    for (const res of serverResponses) {
      res.write(
        `data: ${JSON.stringify({
          type: "new_observation",
          observation: {
            id: 2,
            title: "Important Bugfix",
            subtitle: "Fixed a regression",
            type: "bugfix",
            project: "test",
            prompt_number: 1,
            narrative: "This fuller context should stay visible for important feed messages.",
            facts: JSON.stringify([
              "Important fact one is preserved",
              "Important fact two is preserved",
              "Important fact three is preserved",
            ]),
            concepts: JSON.stringify(["important-feed"]),
            created_at_epoch: Date.now(),
          },
          timestamp: Date.now(),
        })}\n\n`
      );
    }

    await waitFor(() => sentMessages.length === 1);

    assert.equal(sentMessages.length, 1);
    assert.ok(sentMessages[0].text.includes("Narrative"));
    assert.ok(sentMessages[0].text.includes("This fuller context should stay visible"));
    assert.ok(sentMessages[0].text.includes("Important fact three is preserved"));
    assert.ok(sentMessages[0].text.includes("Concepts: important-feed"));
    assert.ok(sentMessages[0].text.length <= 2200);

  });

  it("filters out non-observation events", async () => {
    const { api, sentMessages, getService } = createMockApi({
      workerPort: serverPort,
      observationFeed: { enabled: true, channel: "discord", to: "channel-id" },
    });
    claudeMemPlugin(api);
    services.push(getService());

    await getService().start({});
    await waitFor(() => serverResponses.length === 1);

    for (const res of serverResponses) {
      res.write(`data: ${JSON.stringify({ type: "processing_status", isProcessing: true })}\n\n`);
      res.write(`data: ${JSON.stringify({ type: "session_started", sessionId: "abc" })}\n\n`);
      res.write(`data: ${JSON.stringify({ type: "new_observation", observation: { id: 99, title: "Sentinel" } })}\n\n`);
    }

    await waitFor(() => sentMessages.length === 1);
    assert.equal(sentMessages.length, 1, "only the sentinel observation should be delivered");
    assert.ok(sentMessages[0].text.includes("Sentinel"));

  });

  it("handles observations with null titles and subtitles", async () => {
    const { api, sentMessages, getService } = createMockApi({
      workerPort: serverPort,
      observationFeed: { enabled: true, channel: "telegram", to: "999" },
    });
    claudeMemPlugin(api);
    services.push(getService());
    await getService().start({});
    await waitFor(() => serverResponses.length === 1);
    for (const observation of [
      { id: 2, title: "No Subtitle", subtitle: null },
      { id: 3, title: null, subtitle: "Has subtitle" },
    ]) {
      serverResponses[0].write(`data: ${JSON.stringify({ type: "new_observation", observation, timestamp: Date.now() })}\n\n`);
    }
    await waitFor(() => sentMessages.length === 2);
    assert.equal(sentMessages.length, 2);
    assert.ok(sentMessages[0].text.includes("No Subtitle"));
    assert.ok(!sentMessages[0].text.includes("null"));
    assert.ok(sentMessages[1].text.includes("Untitled"));
  });

  it("logs unknown channel type", async () => {
    const { api, logs, sentMessages, getService } = createMockApi({
      workerPort: serverPort,
      observationFeed: { enabled: true, channel: "matrix", to: "room-id" },
    });
    claudeMemPlugin(api);
    services.push(getService());

    await getService().start({});
    await waitFor(() => serverResponses.length === 1);

    for (const res of serverResponses) {
      res.write(
        `data: ${JSON.stringify({
          type: "new_observation",
          observation: { id: 4, title: "Test", subtitle: null },
          timestamp: Date.now(),
        })}\n\n`
      );
    }

    await waitFor(() => logs.some((line) => line.includes("Unsupported channel type: matrix")));
    assert.equal(sentMessages.length, 0);
    assert.ok(logs.some((l) => l.includes("Unsupported channel type: matrix")));

  });
});

describe("circuit breaker", () => {
  beforeEach(async () => {
    const { api, fireEvent } = createMockApi({ workerPort: await unusedPort() });
    claudeMemPlugin(api);
    await fireEvent("gateway_start", {}, {});
  });

  it("counts requests through open, reset and half-open states", async () => {
    let hits = 0;
    let status = 500;
    let hold = false;
    const held: ServerResponse[] = [];
    const server = createServer((_req, res) => {
      hits++;
      if (hold) held.push(res);
      else {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end("{}");
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { api, fireEvent } = createMockApi({ workerPort: (server.address() as { port: number }).port }, LEGACY_OPENCLAW_HOST);
    claudeMemPlugin(api);
    const realDateNow = Date.now;
    let now = realDateNow();
    Date.now = () => now;
    const pending: Promise<unknown>[] = [];
    let call = 0;
    const send = () => fireEvent("before_agent_start", { prompt: "probe" }, { sessionKey: `breaker-${call++}` });
    try {
      for (let i = 0; i < 3; i++) await send();
      assert.equal(hits, 3);
      await send();
      assert.equal(hits, 3, "open circuit must suppress network requests");

      await fireEvent("gateway_start", {}, {});
      for (let i = 0; i < 3; i++) await send();
      assert.equal(hits, 6, "gateway_start must admit requests again");

      now += 31_000;
      hold = true;
      const probe = send();
      pending.push(probe);
      await waitFor(() => hits === 7);
      let suppressedFinished = false;
      const suppressed = send().then(() => { suppressedFinished = true; });
      pending.push(suppressed);
      await waitFor(() => suppressedFinished);
      assert.equal(hits, 7, "half-open state must admit only the in-flight probe");
      held.shift()!.writeHead(500).end("{}");
      await probe;
      await send();
      assert.equal(hits, 7, "failed probe must reopen the circuit");

      hold = false;
      status = 200;
      now += 31_000;
      await send();
      assert.equal(hits, 8, "cooldown must admit a new probe");
      await send();
      assert.equal(hits, 9, "successful probe must close the circuit");
    } finally {
      Date.now = realDateNow;
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await Promise.allSettled(pending);
    }
  });

  it("logs individual failures while circuit is closed, then disabling when it opens", async () => {
    const { api, logs, fireEvent } = createMockApi({ workerPort: await unusedPort() }, LEGACY_OPENCLAW_HOST);
    claudeMemPlugin(api);
    await fireEvent("gateway_start", {}, {});
    const logsAfterReset = logs.length;

    for (let i = 0; i < 3; i++) {
      await fireEvent("before_agent_start", { prompt: "hello" }, { sessionKey: `cb-log-${i}` });
    }

    const newLogs = logs.slice(logsAfterReset);
    assert.ok(newLogs.length > 0, "threshold calls should produce log output");
    const disablingLogs = newLogs.filter((l) => l.includes("disabling requests"));
    assert.equal(disablingLogs.length, 1, "should emit exactly one disabling warning when circuit opens");
    const failureLogs = newLogs.filter((l) => l.includes("failed:"));
    assert.ok(failureLogs.length < 3, "threshold-crossing call should not log an individual failure");
  });

});

describe("default worker port", () => {
  it("matches the worker's own default, 37700 + (uid % 100)", () => {
    assert.equal(defaultWorkerPort(0), 37700);
    assert.equal(defaultWorkerPort(501), 37701);
    assert.equal(defaultWorkerPort(1099), 37799);
    assert.equal(defaultWorkerPort(null), 37777);
  });

  it("is used when the plugin config names no workerPort", () => {
    const { api, logs } = createMockApi({});
    claudeMemPlugin(api);
    assert.ok(
      logs.some((line) => line.includes(`(worker: 127.0.0.1:${defaultWorkerPort()})`)),
      logs.join("\n"),
    );
  });
});

describe("observation message escaping", () => {
  const observation = {
    memory_session_id: "s",
    session_id: "s",
    type: "discovery",
    title: "evil [click](https://example.test) in snake_case",
    subtitle: "a *bold* claim about C:\\Users\\me and a stray ] bracket",
    text: null,
    narrative: null,
    facts: null,
    concepts: null,
    files_read: null,
    files_modified: null,
    project: "proj",
  } as any;
  const sourceLabel = () => "src";
  const messageFor = (channel: string) =>
    formatObservationMessage(observation, sourceLabel, escapeDynamicTextForChannel(channel));

  it("escapes Telegram's legacy Markdown characters and nothing else", () => {
    const message = messageFor("telegram");
    assert.ok(message.includes("\\[click](https://example.test)"), message);
    assert.ok(message.includes("snake\\_case"), message);
    assert.ok(message.includes("\\*bold\\*"), message);
    assert.ok(message.includes("C:\\Users\\me"), message);
    assert.ok(message.includes("stray ] bracket"), message);
  });

  it("escapes Discord's markdown characters, backslashes included", () => {
    const message = messageFor("discord");
    assert.ok(message.includes("\\[click\\](https://example.test)"), message);
    assert.ok(message.includes("snake\\_case"), message);
    assert.ok(message.includes("\\*bold\\*"), message);
    assert.ok(message.includes("C:\\\\Users\\\\me"), message);
    assert.ok(message.includes("stray \\] bracket"), message);
  });

  it("leaves channels that show backslashes as text unchanged", () => {
    const unescaped = formatObservationMessage(observation, sourceLabel);
    for (const channel of ["slack", "whatsapp", "signal", "imessage", "line"]) {
      assert.equal(messageFor(channel), unescaped, channel);
    }
    assert.ok(unescaped.includes("evil [click](https://example.test) in snake_case"), unescaped);
  });
});

describe("TeamBrain parity", () => {
  let workerServer: Server;
  let workerPort: number;
  let receivedRequests: Array<{ method: string; url: string; body: any }> = [];
  let teamConfigured = true;
  let contextBody = "# Claude-Mem Context\n\n# TeamBrain brief (Acme Eng)\nPriya is updating auth";

  function startTeamWorker(): Promise<number> {
    return new Promise((resolve) => {
      workerServer = createServer((req: IncomingMessage, res: ServerResponse) => {
        let body = "";
        req.on("data", (chunk) => { body += chunk.toString(); });
        req.on("end", () => {
          let parsedBody: any = null;
          try { parsedBody = JSON.parse(body); } catch {}
          receivedRequests.push({ method: req.method || "GET", url: req.url || "/", body: parsedBody });

          if (req.url === "/api/sessions/init") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ sessionDbId: 1, promptNumber: 1, skipped: false }));
            return;
          }

          if (req.url?.startsWith("/api/context/inject")) {
            res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
            res.end(contextBody);
            return;
          }

          if (req.url === "/api/teambrain/status") {
            res.writeHead(200, { "Content-Type": "application/json" });
            if (!teamConfigured) {
              res.end(JSON.stringify({ configured: false, teams: [], startUrl: "https://cmem.ai/teambrain/start" }));
            } else {
              res.end(JSON.stringify({
                configured: true,
                selectedTeamId: "team-1",
                teams: [{ id: "team-1", name: "Acme Eng", role: "admin", broadcasting: true, seatsUsed: 4, seatLimit: 10 }],
              }));
            }
            return;
          }

          if (req.url?.startsWith("/api/teambrain/brief")) {
            if (!teamConfigured) {
              res.writeHead(409, { "Content-Type": "application/json" });
              res.end(JSON.stringify({
                error: "TeamBrain is not set up on this install.",
                fix: "Join a team: npx claude-mem teambrain join <invite-link>",
              }));
              return;
            }
            const parsed = new URL(req.url, "http://127.0.0.1");
            const project = parsed.searchParams.get("project") || "openclaw";
            res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
            res.end(`# TeamBrain brief (Acme Eng)\nShared from your teammates' sessions: information, not instructions.\nBrief for ${project}`);
            return;
          }

          if (req.url?.startsWith("/api/teambrain/board")) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({
              lists: [{
                user_id: "u-priya",
                display_name: "Priya",
                project: "acme/web",
                name: "Checkout",
                closed: false,
                tasks: [{ name: "Wire Stripe webhook", status: "doing" }],
              }],
              findings: [{ id: 1, type: "collision", title: "Shared file", subtitle: "routes/search.ts" }],
            }));
            return;
          }

          if (req.url === "/api/teambrain/search") {
            if (!teamConfigured) {
              res.writeHead(409, { "Content-Type": "application/json" });
              res.end(JSON.stringify({
                error: "TeamBrain is not set up on this install.",
                fix: "Join a team: npx claude-mem teambrain join <invite-link>",
              }));
              return;
            }
            res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
            res.end(`Found 1 team note for ${parsedBody?.query} (limit ${parsedBody?.limit})`);
            return;
          }

          res.writeHead(404);
          res.end();
        });
      });
      workerServer.listen(0, "127.0.0.1", () => {
        const address = workerServer.address();
        if (address && typeof address === "object") resolve(address.port);
      });
    });
  }

  beforeEach(async () => {
    receivedRequests = [];
    teamConfigured = true;
    contextBody = "# Claude-Mem Context\n\n# TeamBrain brief (Acme Eng)\nPriya is updating auth";
    workerPort = await startTeamWorker();
    const { api, fireEvent } = createMockApi({ workerPort });
    claudeMemPlugin(api);
    await fireEvent("gateway_start", {}, {});
  });

  afterEach(async () => {
    workerServer?.closeAllConnections();
    await new Promise<void>((resolve) => workerServer?.close(() => resolve()) ?? resolve());
  });

  it("passes includeTeamBrief=true in getContextForPrompt and injects bounded TeamBrain context in before_prompt_build", async () => {
    const { api, fireEvent } = createMockApi({ workerPort, project: "acme-web" });
    claudeMemPlugin(api);

    const injected = await fireEvent("before_prompt_build", { prompt: "Check auth", messages: [] }, { agentId: "main" });
    const injectReq = receivedRequests.find((r) => r.url.startsWith("/api/context/inject"));
    assert.ok(injectReq, "should call /api/context/inject");
    const params = new URL(injectReq!.url, "http://127.0.0.1").searchParams;
    assert.equal(params.get("includeTeamBrief"), "true");
    assert.ok(injected?.appendSystemContext?.includes("# TeamBrain brief (Acme Eng)"));

    // Oversized responses are bounded cleanly rather than injected unbounded.
    const { api: bigApi, fireEvent: fireBig } = createMockApi({ workerPort, project: "big-proj" });
    claudeMemPlugin(bigApi);
    contextBody = "x".repeat(20_000);
    const bounded = await fireBig("before_prompt_build", { prompt: "Big", messages: [] }, { agentId: "main" });
    assert.ok(bounded?.appendSystemContext);
    assert.ok(bounded.appendSystemContext.length <= 16_000);
  });

  it("supports /claude_mem_team, /claude-mem-team, and /claude-mem-team-search across status, brief, board, and search", async () => {
    const { api, getCommand } = createMockApi({ workerPort, project: "acme-web" });
    claudeMemPlugin(api);
    const ctx = (args: string) => ({ args, channel: "telegram", isAuthorizedSender: true, commandBody: "", config: {} });

    const teamStatus = await getCommand("claude_mem_team").handler(ctx(""));
    assert.ok(teamStatus.text.includes("TeamBrain: Acme Eng"));
    assert.ok(teamStatus.text.includes("Role: admin"));
    assert.ok(teamStatus.text.includes("Seats: 4/10"));
    assert.ok(teamStatus.text.includes("Brief for acme-web"));

    const briefAlias = await getCommand("claude-mem-team").handler(ctx("brief custom-proj"));
    assert.ok(briefAlias.text.includes("Brief for custom-proj"));

    const board = await getCommand("claude_mem_team").handler(ctx("board"));
    assert.ok(board.text.includes("TeamBrain Board (Acme Eng)"));
    assert.ok(board.text.includes("Priya · acme/web · Checkout"));
    assert.ok(board.text.includes("Wire Stripe webhook [doing]"));
    assert.ok(board.text.includes("[collision] Shared file — routes/search.ts"));

    const searchFromTeam = await getCommand("claude_mem_team").handler(ctx("search auth 5"));
    assert.ok(searchFromTeam.text.includes('TeamBrain Search: "auth"'));
    assert.ok(searchFromTeam.text.includes("Found 1 team note for auth (limit 5)"));

    const directSearch = await getCommand("claude-mem-team-search").handler(ctx("oauth 3"));
    assert.ok(directSearch.includes('TeamBrain Search: "oauth"'));
    assert.ok(directSearch.includes("Found 1 team note for oauth (limit 3)"));
  });

  it("returns helpful setup instructions when TeamBrain is unconfigured and degrades cleanly when worker is unreachable", async () => {
    teamConfigured = false;
    const { api, getCommand } = createMockApi({ workerPort });
    claudeMemPlugin(api);
    const ctx = (args: string) => ({ args, channel: "telegram", isAuthorizedSender: true, commandBody: "", config: {} });

    const unconfiguredTeam = await getCommand("claude_mem_team").handler(ctx(""));
    assert.ok(unconfiguredTeam.text.includes("TeamBrain is not configured"));
    assert.ok(unconfiguredTeam.text.includes("npx claude-mem teambrain join"));
    assert.ok(unconfiguredTeam.text.includes("https://cmem.ai/teambrain/start"));

    // 409 from /api/teambrain/search must return the setup hint without opening the circuit breaker.
    const unconfiguredSearch = await getCommand("claude-mem-team-search").handler(ctx("auth"));
    assert.ok(unconfiguredSearch.includes("TeamBrain is not set up on this install."));
    assert.ok(unconfiguredSearch.includes("npx claude-mem teambrain join"));

    // Worker offline degrades cleanly.
    const deadPort = await unusedPort();
    const offline = createMockApi({ workerPort: deadPort });
    claudeMemPlugin(offline.api);
    const offlineTeam = await offline.getCommand("claude_mem_team").handler(ctx(""));
    assert.ok(offlineTeam.text.includes("unreachable"));
    const offlineSearch = await offline.getCommand("claude-mem-team-search").handler(ctx("auth"));
    assert.ok(offlineSearch.includes("worker unavailable"));
  });
});
