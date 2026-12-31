import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createCore,
  fetchSemanticForPrompt,
  semanticInjectionSettings,
} from "../../src/integrations/opencode-plugin/core";
import { createV1Hooks } from "../../src/integrations/opencode-plugin/v1";
import { setupV2, type OpenCodePluginContextV2, type V2BusEvent } from "../../src/integrations/opencode-plugin/v2";

describe("semantic injection settings", () => {
  it("is off by default with limit 5 and narrative format", () => {
    expect(semanticInjectionSettings({})).toEqual({
      enabled: false,
      limit: 5,
      format: "narrative",
    });
  });

  it("reads the enable flag case-insensitively", () => {
    expect(semanticInjectionSettings({ CLAUDE_MEM_SEMANTIC_INJECT: "TRUE" }).enabled).toBe(true);
  });

  it("clamps the limit to the worker's maximum", () => {
    expect(
      semanticInjectionSettings({
        CLAUDE_MEM_SEMANTIC_INJECT: "true",
        CLAUDE_MEM_SEMANTIC_INJECT_LIMIT: "999",
      }).limit,
    ).toBe(20);
  });

  it("clamps the limit to at least one", () => {
    expect(
      semanticInjectionSettings({
        CLAUDE_MEM_SEMANTIC_INJECT: "true",
        CLAUDE_MEM_SEMANTIC_INJECT_LIMIT: "0",
      }).limit,
    ).toBe(1);
  });

  it("falls back to 5 when limit is non-numeric", () => {
    expect(
      semanticInjectionSettings({
        CLAUDE_MEM_SEMANTIC_INJECT: "true",
        CLAUDE_MEM_SEMANTIC_INJECT_LIMIT: "abc",
      }).limit,
    ).toBe(5);
  });

  it("accepts a custom index format", () => {
    expect(
      semanticInjectionSettings({
        CLAUDE_MEM_SEMANTIC_INJECT: "true",
        CLAUDE_MEM_SEMANTIC_INJECT_FORMAT: "index",
      }).format,
    ).toBe("index");
  });
});

describe("fetchSemanticForPrompt", () => {
  const originalFetch = globalThis.fetch;
  const originalTimeout = AbortSignal.timeout;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    AbortSignal.timeout = originalTimeout;
  });

  it("posts to /api/context/semantic with normalized platformSource and 5000 ms timeout", async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const timeoutCalls: number[] = [];
    const fakeSignal = new AbortController().signal;
    AbortSignal.timeout = ((ms: number) => {
      timeoutCalls.push(ms);
      return fakeSignal;
    }) as typeof AbortSignal.timeout;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: String(input), init });
      return new Response(JSON.stringify({ context: "## Relevant Past Work (semantic match)\n\n### Fix", count: 1 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const settings = semanticInjectionSettings({ CLAUDE_MEM_SEMANTIC_INJECT: "true" });
    const promptText = "How did we fix the worker shutdown retry in the installer?";
    const result = await fetchSemanticForPrompt(promptText, "/repo", settings, "OpenCode");

    expect(result).toContain("## Relevant Past Work (semantic match)");
    expect(requests).toHaveLength(1);
    expect(requests[0].url.endsWith("/api/context/semantic")).toBe(true);
    expect(requests[0].init?.method).toBe("POST");
    expect(requests[0].init?.signal).toBe(fakeSignal);
    expect(timeoutCalls).toEqual([5000]);
    expect(JSON.parse(String(requests[0].init?.body))).toEqual({
      q: promptText,
      cwd: "/repo",
      limit: 5,
      format: "narrative",
      platformSource: "opencode",
    });
  });

  it("fails open with no retry storm on 500, thrown fetch, or empty context", async () => {
    const settings = semanticInjectionSettings({ CLAUDE_MEM_SEMANTIC_INJECT: "true" });
    const promptText = "Investigate why semantic injection returns empty on error";

    let callCount = 0;
    globalThis.fetch = (async () => {
      callCount++;
      return new Response("boom", { status: 500 });
    }) as unknown as typeof fetch;
    expect(await fetchSemanticForPrompt(promptText, "/repo", settings, "opencode")).toBe("");
    expect(callCount).toBe(1);

    callCount = 0;
    globalThis.fetch = (async () => {
      callCount++;
      throw new Error("network down");
    }) as unknown as typeof fetch;
    expect(await fetchSemanticForPrompt(promptText, "/repo", settings, "opencode")).toBe("");
    expect(callCount).toBe(1);

    callCount = 0;
    globalThis.fetch = (async () => {
      callCount++;
      return new Response(JSON.stringify({ context: "", count: 0 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;
    expect(await fetchSemanticForPrompt(promptText, "/repo", settings, "opencode")).toBe("");
    expect(callCount).toBe(1);
  });

  it("skips requests when prompt is shorter than 20 characters or setting is disabled", async () => {
    let callCount = 0;
    globalThis.fetch = (async () => {
      callCount++;
      return new Response(JSON.stringify({ context: "unused", count: 1 }), { status: 200 });
    }) as unknown as typeof fetch;

    const enabled = semanticInjectionSettings({ CLAUDE_MEM_SEMANTIC_INJECT: "true" });
    expect(await fetchSemanticForPrompt("too short", "/repo", enabled, "opencode")).toBe("");
    expect(callCount).toBe(0);

    const disabled = semanticInjectionSettings({});
    expect(
      await fetchSemanticForPrompt("This prompt is definitely long enough to trigger", "/repo", disabled, "opencode"),
    ).toBe("");
    expect(callCount).toBe(0);
  });
});

describe("core semantic context cache and lifecycle", () => {
  const originalFetch = globalThis.fetch;
  const originalDataDir = process.env.CLAUDE_MEM_DATA_DIR;
  let tempDataDir: string;

  beforeEach(() => {
    tempDataDir = mkdtempSync(join(tmpdir(), "claude-mem-semantic-core-"));
    process.env.CLAUDE_MEM_DATA_DIR = tempDataDir;
    writeFileSync(
      join(tempDataDir, "settings.json"),
      JSON.stringify({ CLAUDE_MEM_SEMANTIC_INJECT: "true" }),
    );
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setSystemTime();
    if (originalDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
    else process.env.CLAUDE_MEM_DATA_DIR = originalDataDir;
    rmSync(tempDataDir, { recursive: true, force: true });
  });

  function stubSemanticFetch(handler: (query: string, callIndex: number) => Response | Promise<Response>) {
    const queries: string[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { q?: string };
      const query = body.q ?? "";
      queries.push(query);
      return handler(query, queries.length);
    }) as unknown as typeof fetch;
    return { queries };
  }

  it("replaces prompt A with prompt B in the same session, even when A failed inside the 60 s window", async () => {
    const { queries } = stubSemanticFetch((query, index) => {
      if (index === 1) return new Response("fail", { status: 500 });
      return new Response(
        JSON.stringify({ context: `## Relevant Past Work (semantic match)\n\n### ${query}`, count: 1 }),
        { status: 200 },
      );
    });

    const core = createCore({ directory: "/repo" });
    core.primeSemanticContext("s-replace", "First long prompt that fails on worker lookup");
    expect(await core.semanticContext("s-replace")).toBe("");

    core.primeSemanticContext("s-replace", "Second long prompt on a different topic");
    const second = await core.semanticContext("s-replace");
    expect(second).toContain("## Relevant Past Work (semantic match)");
    expect(second).toContain("Second long prompt on a different topic");
    expect(queries).toHaveLength(2);
  });

  it("clears any stale semantic block when a subsequent prompt is shorter than 20 characters", async () => {
    const { queries } = stubSemanticFetch((query) =>
      new Response(JSON.stringify({ context: `## Relevant Past Work (semantic match)\n\n### ${query}`, count: 1 }), {
        status: 200,
      }),
    );

    const core = createCore({ directory: "/repo" });
    core.primeSemanticContext("s-short", "Initial long prompt that populates the cache");
    expect(await core.semanticContext("s-short")).toContain("## Relevant Past Work (semantic match)");

    core.primeSemanticContext("s-short", "ok");
    expect(await core.semanticContext("s-short")).toBe("");
    expect(queries).toHaveLength(1);
  });

  it("reuses the cached semantic block across consecutive semanticContext calls without extra requests", async () => {
    const { queries } = stubSemanticFetch(() =>
      new Response(JSON.stringify({ context: "## Relevant Past Work (semantic match)\n\n### Cached", count: 1 }), {
        status: 200,
      }),
    );

    const core = createCore({ directory: "/repo" });
    core.primeSemanticContext("s-reuse", "Prompt long enough to be cached for this turn");
    expect(await core.semanticContext("s-reuse")).toContain("### Cached");
    expect(await core.semanticContext("s-reuse")).toContain("### Cached");
    expect(queries).toHaveLength(1);
  });

  it("clears cached semantic context via forgetSemanticContext, forgetMemoryContext, and forgetSession", async () => {
    const { queries } = stubSemanticFetch((_q, index) =>
      new Response(JSON.stringify({ context: `## Relevant Past Work (semantic match)\n\n### Turn ${index}`, count: 1 }), {
        status: 200,
      }),
    );

    const core = createCore({ directory: "/repo" });
    const prompt = "Prompt long enough to test cache clearing methods";

    core.primeSemanticContext("s-forget", prompt);
    expect(await core.semanticContext("s-forget")).toContain("### Turn 1");
    core.forgetSemanticContext("s-forget");
    expect(await core.semanticContext("s-forget")).toBe("");

    core.primeSemanticContext("s-forget", prompt);
    expect(await core.semanticContext("s-forget")).toContain("### Turn 2");
    core.forgetMemoryContext("s-forget");
    expect(await core.semanticContext("s-forget")).toBe("");

    core.primeSemanticContext("s-forget", prompt);
    expect(await core.semanticContext("s-forget")).toContain("### Turn 3");
    core.forgetSession("s-forget");
    expect(await core.semanticContext("s-forget")).toBe("");
    expect(queries).toHaveLength(3);
  });

  it("caches a failed lookup for 60 s and refetches only when primed again after the window", async () => {
    const { queries } = stubSemanticFetch((_q, index) => {
      if (index === 1) return new Response("unavailable", { status: 503 });
      return new Response(JSON.stringify({ context: "## Relevant Past Work (semantic match)\n\n### Recovered", count: 1 }), {
        status: 200,
      });
    });

    const core = createCore({ directory: "/repo" });
    const prompt = "Prompt long enough to exercise the failure retry window";

    core.primeSemanticContext("s-window", prompt);
    expect(await core.semanticContext("s-window")).toBe("");
    expect(await core.semanticContext("s-window")).toBe("");
    core.primeSemanticContext("s-window", prompt);
    expect(await core.semanticContext("s-window")).toBe("");
    expect(queries).toHaveLength(1);

    setSystemTime(Date.now() + 60_001);
    expect(await core.semanticContext("s-window")).toBe("");
    expect(queries).toHaveLength(1);

    core.primeSemanticContext("s-window", prompt);
    expect(await core.semanticContext("s-window")).toContain("### Recovered");
    expect(queries).toHaveLength(2);
  });

  it("strips private tags before checking length, caching, or querying, and clears stale cache if nothing remains", async () => {
    const { queries } = stubSemanticFetch((query) =>
      new Response(JSON.stringify({ context: `## Relevant Past Work (semantic match)\n\n### ${query}`, count: 1 }), {
        status: 200,
      }),
    );

    const core = createCore({ directory: "/repo" });
    core.primeSemanticContext(
      "s-private",
      "Public context question long enough <private>secret token 12345</private>",
    );
    const first = await core.semanticContext("s-private");
    expect(first).toContain("Public context question long enough");
    expect(queries).toEqual(["Public context question long enough"]);

    core.primeSemanticContext("s-private", "<private>only private secret text here that is long</private>");
    expect(await core.semanticContext("s-private")).toBe("");
    expect(queries).toHaveLength(1);
  });

  it("refetches when the same prompt is primed on a subsequent user turn after a successful lookup", async () => {
    const { queries } = stubSemanticFetch((_q, index) =>
      new Response(JSON.stringify({ context: `## Relevant Past Work (semantic match)\n\n### Turn ${index}`, count: 1 }), {
        status: 200,
      }),
    );

    const core = createCore({ directory: "/repo" });
    const prompt = "Repeated question across two turns in the same session";

    core.primeSemanticContext("s-repeat", prompt);
    expect(await core.semanticContext("s-repeat")).toContain("### Turn 1");
    expect(await core.semanticContext("s-repeat")).toContain("### Turn 1");
    expect(queries).toHaveLength(1);

    core.primeSemanticContext("s-repeat", prompt);
    expect(await core.semanticContext("s-repeat")).toContain("### Turn 2");
    expect(queries).toHaveLength(2);
  });

  it("evicts the oldest cached entry when exceeding 1000 sessions", async () => {
    const { queries } = stubSemanticFetch((query) =>
      new Response(JSON.stringify({ context: `## Relevant Past Work (semantic match)\n\n### ${query}`, count: 1 }), {
        status: 200,
      }),
    );

    const core = createCore({ directory: "/repo" });
    for (let i = 0; i < 1005; i++) {
      core.primeSemanticContext(`s-evict-${i}`, `Prompt number ${i} long enough for eviction test`);
    }
    expect(await core.semanticContext("s-evict-0")).toBe("");
    expect(await core.semanticContext("s-evict-1004")).toContain("Prompt number 1004");
    expect(queries).toHaveLength(1005);
  });
});

describe("V1 adapter per-prompt semantic injection", () => {
  const originalFetch = globalThis.fetch;
  const originalDataDir = process.env.CLAUDE_MEM_DATA_DIR;
  let tempDataDir: string;

  beforeEach(() => {
    tempDataDir = mkdtempSync(join(tmpdir(), "claude-mem-semantic-v1-"));
    process.env.CLAUDE_MEM_DATA_DIR = tempDataDir;
    writeFileSync(
      join(tempDataDir, "settings.json"),
      JSON.stringify({ CLAUDE_MEM_SEMANTIC_INJECT: "true" }),
    );
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
    else process.env.CLAUDE_MEM_DATA_DIR = originalDataDir;
    rmSync(tempDataDir, { recursive: true, force: true });
  });

  function stubV1Worker() {
    let semanticCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/context/semantic")) {
        semanticCalls++;
        return new Response(
          JSON.stringify({ context: `## Relevant Past Work (semantic match)\n\n### Match ${semanticCalls}`, count: 1 }),
          { status: 200 },
        );
      }
      if (url.includes("/api/context/inject")) {
        return new Response("Recency context block", { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;
    return { getSemanticCalls: () => semanticCalls };
  }

  it("attaches semantic block as a synthetic user part without mutating system.transform when enabled", async () => {
    const tracker = stubV1Worker();
    const hooks = createV1Hooks({ directory: "/repo-v1" });

    const parts: Array<{ type?: string; text?: string; synthetic?: boolean }> = [
      { type: "text", text: "Prompt long enough to trigger V1 semantic recall" },
    ];
    await hooks["chat.message"]({}, {
      message: { id: "msg_1", role: "user", sessionID: "v1-s1" },
      parts,
    });

    expect(parts).toHaveLength(2);
    expect(parts[1].synthetic).toBe(true);
    expect(parts[1].text).toContain("## Relevant Past Work (semantic match)");

    const out = { system: ["base"] };
    await hooks["experimental.chat.system.transform"]({ sessionID: "v1-s1" }, out);

    expect(out.system).toEqual(["base", "Recency context block"]);
    expect(tracker.getSemanticCalls()).toBe(1);
  });

  it("gives the recall part the id, session and message OpenCode 1.x stores every part under", async () => {
    // OpenCode 1.x assigns id/sessionID/messageID to the user's parts before
    // chat.message, then saves every part in output.parts as its own row:
    // session_id and message_id are NOT NULL and a part id starts with "prt".
    stubV1Worker();
    const hooks = createV1Hooks({ directory: "/repo-v1-ids" });
    const userPartId = "prt_000000000001AAAAAAAAAAAAAA";
    const parts: Array<{ id?: string; sessionID?: string; messageID?: string; type: string; text?: string; synthetic?: boolean }> = [
      { id: userPartId, sessionID: "v1-ids", messageID: "msg_ids", type: "text", text: "Prompt long enough to trigger V1 semantic recall" },
    ];
    await hooks["chat.message"]({}, {
      message: { id: "msg_ids", role: "user", sessionID: "v1-ids" },
      parts,
    });

    expect(parts).toHaveLength(2);
    const recall = parts[1];
    expect(recall.synthetic).toBe(true);
    expect(recall.sessionID).toBe("v1-ids");
    expect(recall.messageID).toBe("msg_ids");
    expect(recall.id).toMatch(/^prt_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
    // OpenCode orders a message's parts by id, so the recall follows the prompt.
    expect(recall.id! > userPartId).toBe(true);
  });

  it("keeps recall in the system prompt for a turn whose message has no id, instead of a part OpenCode cannot store", async () => {
    stubV1Worker();
    const hooks = createV1Hooks({ directory: "/repo-v1-noid" });
    const parts = [{ type: "text", text: "Prompt long enough to trigger V1 semantic recall" }];
    await hooks["chat.message"]({}, {
      message: { role: "user", sessionID: "v1-noid" },
      parts,
    });
    expect(parts).toHaveLength(1);

    const out = { system: ["base"] };
    await hooks["experimental.chat.system.transform"]({ sessionID: "v1-noid" }, out);
    expect(out.system[1]).toBe("Recency context block");
    expect(out.system[2]).toContain("## Relevant Past Work (semantic match)");

    // The next turn with an id goes back to the user message, and the system prompt is stable again.
    const nextParts = [{ type: "text", text: "Second prompt long enough to trigger V1 semantic recall" }];
    await hooks["chat.message"]({}, {
      message: { id: "msg_next", role: "user", sessionID: "v1-noid" },
      parts: nextParts,
    });
    expect(nextParts).toHaveLength(2);
    const outNext = { system: ["base"] };
    await hooks["experimental.chat.system.transform"]({ sessionID: "v1-noid" }, outNext);
    expect(outNext.system).toEqual(["base", "Recency context block"]);
  });

  it("skips semantic requests and injection when disabled", async () => {
    writeFileSync(join(tempDataDir, "settings.json"), JSON.stringify({ CLAUDE_MEM_SEMANTIC_INJECT: "false" }));
    const tracker = stubV1Worker();
    const hooks = createV1Hooks({ directory: "/repo-v1-off" });

    const parts = [{ type: "text", text: "Prompt long enough even though setting is off" }];
    await hooks["chat.message"]({}, {
      message: { id: "msg_2", role: "user", sessionID: "v1-s2" },
      parts,
    });

    const out = { system: ["base"] };
    await hooks["experimental.chat.system.transform"]({ sessionID: "v1-s2" }, out);

    expect(parts).toHaveLength(1);
    expect(out.system).toEqual(["base", "Recency context block"]);
    expect(tracker.getSemanticCalls()).toBe(0);
  });

  it("keeps system.transform identical across consecutive prompts with distinct semantic matches", async () => {
    const tracker = stubV1Worker();
    const hooks = createV1Hooks({ directory: "/repo-v1-stable" });

    const parts1 = [{ type: "text", text: "First prompt long enough to trigger V1 semantic recall" }];
    await hooks["chat.message"]({}, { message: { id: "msg_3", role: "user", sessionID: "v1-s3" }, parts: parts1 });
    const out1 = { system: ["base"] };
    await hooks["experimental.chat.system.transform"]({ sessionID: "v1-s3" }, out1);

    const parts2 = [{ type: "text", text: "Second prompt on a different topic to trigger new recall" }];
    await hooks["chat.message"]({}, { message: { id: "msg_4", role: "user", sessionID: "v1-s3" }, parts: parts2 });
    const out2 = { system: ["base"] };
    await hooks["experimental.chat.system.transform"]({ sessionID: "v1-s3" }, out2);

    expect(parts1[1]?.text).toContain("### Match 1");
    expect(parts2[1]?.text).toContain("### Match 2");
    expect(out2.system).toEqual(out1.system);
    expect(tracker.getSemanticCalls()).toBe(2);
  });

  it("clears cached semantic block on compaction and session.deleted, and refetches on next prompt", async () => {
    const tracker = stubV1Worker();
    const hooks = createV1Hooks({ directory: "/repo-v1-clear" });

    const parts1 = [{ type: "text", text: "First prompt before compaction clears the cache" }];
    await hooks["chat.message"]({}, {
      message: { id: "msg_5", role: "user", sessionID: "v1-s4" },
      parts: parts1,
    });
    expect(parts1.some((p) => p.text?.includes("### Match 1"))).toBe(true);

    await hooks["experimental.session.compacting"]({ sessionID: "v1-s4" });
    const outAfterCompact = { system: ["base"] };
    await hooks["experimental.chat.system.transform"]({ sessionID: "v1-s4" }, outAfterCompact);
    expect(outAfterCompact.system.some((entry) => entry.includes("## Relevant Past Work"))).toBe(false);
    expect(tracker.getSemanticCalls()).toBe(1);

    const parts2 = [{ type: "text", text: "Second prompt after compaction primes fresh recall" }];
    await hooks["chat.message"]({}, {
      message: { id: "msg_6", role: "user", sessionID: "v1-s4" },
      parts: parts2,
    });
    expect(parts2.some((p) => p.text?.includes("### Match 2"))).toBe(true);
    expect(tracker.getSemanticCalls()).toBe(2);

    await hooks.event({ event: { type: "session.deleted", properties: { sessionID: "v1-s4" } } });
    const parts3 = [{ type: "text", text: "Third prompt after deletion primes fresh recall" }];
    await hooks["chat.message"]({}, {
      message: { id: "msg_7", role: "user", sessionID: "v1-s4" },
      parts: parts3,
    });
    expect(parts3.some((p) => p.text?.includes("### Match 3"))).toBe(true);
    expect(tracker.getSemanticCalls()).toBe(3);
  });

  it("skips semantic attachment on an image-only / empty-text user turn without calling init or semantic", async () => {
    let initCalls = 0;
    let semanticCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/sessions/init")) {
        initCalls++;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.includes("/api/context/semantic")) {
        semanticCalls++;
        return new Response(
          JSON.stringify({ context: "## Relevant Past Work (semantic match)\n\n### Prior", count: 1 }),
          { status: 200 },
        );
      }
      return new Response("", { status: 200 });
    }) as unknown as typeof fetch;

    const hooks = createV1Hooks({ directory: "/repo-v1-img" });
    const parts1 = [{ type: "text", text: "Prompt long enough to populate semantic context" }];
    await hooks["chat.message"]({}, {
      message: { id: "msg_8", role: "user", sessionID: "v1-img" },
      parts: parts1,
    });
    expect(parts1.some((p) => p.text?.includes("### Prior"))).toBe(true);
    expect(initCalls).toBe(1);
    expect(semanticCalls).toBe(1);

    const parts2 = [{ type: "image" as unknown as "text" }];
    await hooks["chat.message"]({}, {
      message: { id: "msg_9", role: "user", sessionID: "v1-img" },
      parts: parts2,
    });
    expect(parts2).toHaveLength(1);
    expect(initCalls).toBe(1);
    expect(semanticCalls).toBe(1);
  });
});

describe("V2 adapter per-prompt semantic injection", () => {
  const originalFetch = globalThis.fetch;
  const originalDataDir = process.env.CLAUDE_MEM_DATA_DIR;
  let tempDataDir: string;

  beforeEach(() => {
    tempDataDir = mkdtempSync(join(tmpdir(), "claude-mem-semantic-v2-"));
    process.env.CLAUDE_MEM_DATA_DIR = tempDataDir;
    writeFileSync(
      join(tempDataDir, "settings.json"),
      JSON.stringify({ CLAUDE_MEM_SEMANTIC_INJECT: "true" }),
    );
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
    else process.env.CLAUDE_MEM_DATA_DIR = originalDataDir;
    rmSync(tempDataDir, { recursive: true, force: true });
  });

  function createRecordingV2Host() {
    const sessionHooks = new Map<string, (event: unknown) => Promise<void> | void>();
    let emitBusEvent: ((event: V2BusEvent) => void) | undefined;

    const context: OpenCodePluginContextV2 = {
      directory: "",
      location: { directory: "/repo-v2" },
      session: {
        hook: async (name, callback) => {
          sessionHooks.set(name, callback as (event: unknown) => Promise<void> | void);
          return { dispose: async () => {} };
        },
      },
      event: {
        subscribe: ({ signal }: { signal?: AbortSignal } = {}) => ({
          [Symbol.asyncIterator]: () => {
            const queue: V2BusEvent[] = [];
            let waiter: ((res: IteratorResult<V2BusEvent>) => void) | undefined;
            emitBusEvent = (event) => {
              if (waiter) {
                const resolve = waiter;
                waiter = undefined;
                resolve({ done: false, value: event });
              } else {
                queue.push(event);
              }
            };
            return {
              next: () => {
                if (signal?.aborted) return Promise.resolve({ done: true, value: undefined });
                const nextEvent = queue.shift();
                if (nextEvent) return Promise.resolve({ done: false, value: nextEvent });
                return new Promise<IteratorResult<V2BusEvent>>((resolve) => {
                  waiter = resolve;
                  signal?.addEventListener("abort", () => resolve({ done: true, value: undefined }), { once: true });
                });
              },
            };
          },
        }),
      },
    };

    return { context, sessionHooks, emitBus: (event: V2BusEvent) => emitBusEvent?.(event) };
  }

  it("injects recency and semantic blocks in one tagged part, avoids stacking, and clears on compaction/delete", async () => {
    let semanticCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/context/semantic")) {
        semanticCalls++;
        return new Response(
          JSON.stringify({ context: `## Relevant Past Work (semantic match)\n\n### V2 Match ${semanticCalls}`, count: 1 }),
          { status: 200 },
        );
      }
      if (url.includes("/api/context/inject")) {
        return new Response("V2 recency context", { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const host = createRecordingV2Host();
    const cleanup = await setupV2(host.context, { resubscribeDelayMs: 5 });
    try {
      const promptHook = host.sessionHooks.get("prompt")!;
      const contextHook = host.sessionHooks.get("context")!;
      const compactionHook = host.sessionHooks.get("compaction")!;

      await promptHook({ sessionID: "v2-s1", prompt: { text: "Prompt long enough to prime V2 semantic recall" } });
      const system: Array<{ type: string; text?: string }> = [{ type: "text", text: "base" }];
      await contextHook({ sessionID: "v2-s1", system });
      await contextHook({ sessionID: "v2-s1", system });

      expect(system).toHaveLength(2);
      expect(system[1].text).toContain("V2 recency context");
      expect(system[1].text).toContain("## Relevant Past Work (semantic match)");
      expect(system[1].text).toContain("### V2 Match 1");
      expect(semanticCalls).toBe(1);

      await compactionHook({ sessionID: "v2-s1" });
      await contextHook({ sessionID: "v2-s1", system });
      expect(system[1].text).not.toContain("## Relevant Past Work (semantic match)");
      expect(semanticCalls).toBe(1);

      await promptHook({ sessionID: "v2-s1", prompt: { text: "Second V2 prompt after compaction primes fresh recall" } });
      await contextHook({ sessionID: "v2-s1", system });
      expect(system[1].text).toContain("### V2 Match 2");
      expect(semanticCalls).toBe(2);

      host.emitBus({ type: "session.deleted", data: { sessionID: "v2-s1" } });
      await new Promise((resolve) => setTimeout(resolve, 10));
      await contextHook({ sessionID: "v2-s1", system });
      expect(system[1].text).not.toContain("## Relevant Past Work (semantic match)");
      expect(semanticCalls).toBe(2);

      await promptHook({ sessionID: "v2-s1", prompt: { text: "Third V2 prompt after deletion primes fresh recall" } });
      await contextHook({ sessionID: "v2-s1", system });
      expect(system[1].text).toContain("### V2 Match 3");
      expect(semanticCalls).toBe(3);
    } finally {
      await cleanup();
    }
  });

  it("clears semantic block on image-only user turn and removes stale tagged part when both recency and semantic are empty", async () => {
    let semanticCalls = 0;
    let initCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/sessions/init")) {
        initCalls++;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.includes("/api/context/semantic")) {
        semanticCalls++;
        return new Response(
          JSON.stringify({ context: "## Relevant Past Work (semantic match)\n\n### Semantic Only", count: 1 }),
          { status: 200 },
        );
      }
      return new Response("", { status: 200 });
    }) as unknown as typeof fetch;

    const host = createRecordingV2Host();
    const cleanup = await setupV2(host.context, { resubscribeDelayMs: 5 });
    try {
      const promptHook = host.sessionHooks.get("prompt")!;
      const contextHook = host.sessionHooks.get("context")!;

      await promptHook({ sessionID: "v2-img", prompt: { text: "Prompt long enough for semantic-only V2 block" } });
      const system: Array<{ type: string; text?: string }> = [{ type: "text", text: "base" }];
      await contextHook({ sessionID: "v2-img", system });
      expect(system).toHaveLength(2);
      expect(system[1].text).toContain("### Semantic Only");

      await promptHook({ sessionID: "v2-img", prompt: { text: "" } });
      await contextHook({ sessionID: "v2-img", system });
      expect(system).toEqual([{ type: "text", text: "base" }]);
      expect(initCalls).toBe(1);
      expect(semanticCalls).toBe(1);
    } finally {
      await cleanup();
    }
  });

  it("keeps system byte-identical across turns and replays per-turn semantic blocks on user messages when messages are present", async () => {
    let semanticCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/context/semantic")) {
        semanticCalls++;
        return new Response(
          JSON.stringify({ context: `## Relevant Past Work (semantic match)\n\n### Turn ${semanticCalls}`, count: 1 }),
          { status: 200 },
        );
      }
      if (url.includes("/api/context/inject")) {
        return new Response("V2 stable recency context", { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const host = createRecordingV2Host();
    const cleanup = await setupV2(host.context, { resubscribeDelayMs: 5 });
    try {
      const promptHook = host.sessionHooks.get("prompt")!;
      const contextHook = host.sessionHooks.get("context")!;
      const compactionHook = host.sessionHooks.get("compaction")!;

      // Turn 1, step 1
      await promptHook({ sessionID: "v2-cache", prompt: { text: "First detailed prompt about database migrations" } });
      const sys1 = [{ type: "text", text: "base" }];
      const msgs1 = [{ id: "m1", role: "user", content: [{ type: "text", text: "First detailed prompt about database migrations" }] }];
      await contextHook({ sessionID: "v2-cache", system: sys1, messages: msgs1 });

      expect(sys1).toHaveLength(2);
      expect(sys1[1].text).toContain("V2 stable recency context");
      expect(sys1[1].text).not.toContain("### Turn 1");
      expect(msgs1[0].content).toHaveLength(2);
      expect(msgs1[0].content[1].text).toContain("### Turn 1");

      // Turn 1, step 2 (tool loop: synthetic user message without a new promptHook must not duplicate Turn 1)
      const sys1b = [{ type: "text", text: "base" }];
      const msgs1b = [
        { id: "m1", role: "user", content: [{ type: "text", text: "First detailed prompt about database migrations" }] },
        { id: "a1", role: "assistant", content: [{ type: "text", text: "Running tool" }] },
        { id: "synth1", role: "user", content: [{ type: "text", text: "Synthetic notice" }] },
      ];
      await contextHook({ sessionID: "v2-cache", system: sys1b, messages: msgs1b });
      expect(sys1b).toEqual(sys1);
      expect(msgs1b[0].content).toEqual(msgs1[0].content);
      expect(msgs1b[2].content).toHaveLength(1);

      // Turn 2: new user prompt must keep system and m1 byte-identical while appending Turn 2 to m2
      await promptHook({ sessionID: "v2-cache", prompt: { text: "Second unrelated prompt about CSS layout grids" } });
      const sys2 = [{ type: "text", text: "base" }];
      const msgs2 = [
        { id: "m1", role: "user", content: [{ type: "text", text: "First detailed prompt about database migrations" }] },
        { id: "a1", role: "assistant", content: [{ type: "text", text: "Done" }] },
        { id: "m2", role: "user", content: [{ type: "text", text: "Second unrelated prompt about CSS layout grids" }] },
      ];
      await contextHook({ sessionID: "v2-cache", system: sys2, messages: msgs2 });

      expect(sys2).toEqual(sys1);
      expect(msgs2[0].content).toEqual(msgs1[0].content);
      expect(msgs2[2].content).toHaveLength(2);
      expect(msgs2[2].content[1].text).toContain("### Turn 2");

      // Turn 3: short prompt (< 20 chars) must keep system, m1, and m2 byte-identical and add nothing to m3
      await promptHook({ sessionID: "v2-cache", prompt: { text: "ok" } });
      const sys3 = [{ type: "text", text: "base" }];
      const msgs3 = [
        { id: "m1", role: "user", content: [{ type: "text", text: "First detailed prompt about database migrations" }] },
        { id: "a1", role: "assistant", content: [{ type: "text", text: "Done" }] },
        { id: "m2", role: "user", content: [{ type: "text", text: "Second unrelated prompt about CSS layout grids" }] },
        { id: "a2", role: "assistant", content: [{ type: "text", text: "Done 2" }] },
        { id: "m3", role: "user", content: [{ type: "text", text: "ok" }] },
      ];
      await contextHook({ sessionID: "v2-cache", system: sys3, messages: msgs3 });

      expect(sys3).toEqual(sys1);
      expect(msgs3[0].content).toEqual(msgs1[0].content);
      expect(msgs3[2].content).toEqual(msgs2[2].content);
      expect(msgs3[4].content).toHaveLength(1);
      expect(semanticCalls).toBe(2);

      // Compaction clears bound semantic turns
      await compactionHook({ sessionID: "v2-cache" });
      const sys4 = [{ type: "text", text: "base" }];
      const msgs4 = [{ id: "m1", role: "user", content: [{ type: "text", text: "Post-compaction checkpoint" }] }];
      await contextHook({ sessionID: "v2-cache", system: sys4, messages: msgs4 });
      expect(msgs4[0].content).toHaveLength(1);
    } finally {
      await cleanup();
    }
  });

  it("keeps queued prompts' recall off the active turn until their own messages arrive", async () => {
    let lookups = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/context/semantic")) return Response.json({ context: `match ${++lookups}` });
      return new Response("");
    }) as unknown as typeof fetch;
    const host = createRecordingV2Host();
    const cleanup = await setupV2(host.context);
    try {
      const sessionID = "v2-queue";
      const prompt = (messageID: string) => host.sessionHooks.get("prompt")!({
        sessionID, messageID, delivery: "queue", prompt: { text: `Detailed prompt about ${messageID}` },
      });
      const build = async (...ids: string[]) => {
        const messages = ids.map(id => ({ id, role: "user", content: `Detailed prompt about ${id}` }));
        const system: unknown[] = [];
        await host.sessionHooks.get("context")!({ sessionID, system, messages });
        expect(system).toEqual([]);
        return messages.map(message => message.content);
      };
      await prompt("active");
      const active = await build("active");
      expect(active[0]).toContain("match 1");
      await prompt("second");
      await prompt("third");
      // Tool steps for the active prompt can run while the inbox holds both prompts.
      expect(await build("active")).toEqual(active);
      await build();
      const resume = () => build("active", "second", "synthetic");
      const [second, repeated] = await Promise.all([resume(), resume()]);
      expect(repeated).toEqual(second);
      expect(second[0]).toBe(active[0]);
      expect(second[1]).toContain("match 2");
      expect(second[2]).toBe("Detailed prompt about synthetic");
      const third = await build("active", "second", "synthetic", "third");
      expect(third.slice(0, 3)).toEqual(second);
      expect(third[3]).toContain("match 3");
      expect(lookups).toBe(3);
    } finally {
      await cleanup();
    }
  });

  it("keeps a turn's recall only while the host still sends that user message", async () => {
    // Memory for replayed recall is bounded by the messages the host sends,
    // not by a fixed turn count.
    let semanticCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/context/semantic")) {
        semanticCalls++;
        return new Response(
          JSON.stringify({ context: `## Relevant Past Work (semantic match)\n\n### Turn ${semanticCalls}`, count: 1 }),
          { status: 200 },
        );
      }
      if (url.includes("/api/context/inject")) return new Response("V2 stable recency context", { status: 200 });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const host = createRecordingV2Host();
    const cleanup = await setupV2(host.context, { resubscribeDelayMs: 5 });
    try {
      const promptHook = host.sessionHooks.get("prompt")!;
      const contextHook = host.sessionHooks.get("context")!;
      const userMessage = (id: string, text: string) => ({ id, role: "user", content: [{ type: "text", text }] });

      await promptHook({ sessionID: "v2-window", prompt: { text: "First detailed prompt about database migrations" } });
      const msgs1 = [userMessage("m1", "First detailed prompt about database migrations")];
      await contextHook({ sessionID: "v2-window", system: [{ type: "text", text: "base" }], messages: msgs1 });
      expect(msgs1[0].content[1].text).toContain("### Turn 1");

      // The host stops sending m1.
      await promptHook({ sessionID: "v2-window", prompt: { text: "Second unrelated prompt about CSS layout grids" } });
      const msgs2 = [userMessage("m2", "Second unrelated prompt about CSS layout grids")];
      await contextHook({ sessionID: "v2-window", system: [{ type: "text", text: "base" }], messages: msgs2 });
      expect(msgs2[0].content[1].text).toContain("### Turn 2");

      const msgs3 = [
        userMessage("m1", "First detailed prompt about database migrations"),
        userMessage("m2", "Second unrelated prompt about CSS layout grids"),
      ];
      await contextHook({ sessionID: "v2-window", system: [{ type: "text", text: "base" }], messages: msgs3 });
      expect(msgs3[0].content).toHaveLength(1);
      expect(msgs3[1].content[1].text).toContain("### Turn 2");
    } finally {
      await cleanup();
    }
  });

  it("replays compaction reminders on their original user turn after reminders stop", async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/context/inject")) {
        return new Response("V2 stable recency context", { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const host = createRecordingV2Host();
    const cleanup = await setupV2(host.context, { resubscribeDelayMs: 5 });
    try {
      const contextHook = host.sessionHooks.get("context")!;
      // Emit session.compaction.ended so compactionSaveRequests queues 2 reminders.
      host.emitBus({ type: "session.compaction.ended", data: { sessionID: "v2-rem" }, location: { directory: "/repo-v2" } });
      await new Promise((resolve) => setTimeout(resolve, 10));

      const sys1 = [{ type: "text", text: "base" }];
      const msgs1 = [{ id: "m1", role: "user", content: [{ type: "text", text: "Continue after compaction" }] }];
      await contextHook({ sessionID: "v2-rem", system: sys1, messages: msgs1 });
      expect(sys1.some((part) => part.text?.includes("work_state_write"))).toBe(false);
      expect(msgs1[0].content).toHaveLength(2);
      expect(msgs1[0].content[1].text).toContain("work_state_write");

      // Second context call consumes the 2nd reminder on m2; m1 stays identical.
      const sys2 = [{ type: "text", text: "base" }];
      const msgs2 = [
        { id: "m1", role: "user", content: [{ type: "text", text: "Continue after compaction" }] },
        { id: "a1", role: "assistant", content: [{ type: "text", text: "Working" }] },
        { id: "m2", role: "user", content: [{ type: "text", text: "Next step" }] },
      ];
      await contextHook({ sessionID: "v2-rem", system: sys2, messages: msgs2 });
      expect(msgs2[0].content).toEqual(msgs1[0].content);
      expect(msgs2[2].content).toHaveLength(2);

      // Third context call has no new reminders left, yet replays earlier reminders verbatim.
      const sys3 = [{ type: "text", text: "base" }];
      const msgs3 = [
        { id: "m1", role: "user", content: [{ type: "text", text: "Continue after compaction" }] },
        { id: "a1", role: "assistant", content: [{ type: "text", text: "Working" }] },
        { id: "m2", role: "user", content: [{ type: "text", text: "Next step" }] },
        { id: "a2", role: "assistant", content: [{ type: "text", text: "Saved" }] },
        { id: "m3", role: "user", content: [{ type: "text", text: "Final check" }] },
      ];
      await contextHook({ sessionID: "v2-rem", system: sys3, messages: msgs3 });
      expect(sys3).toEqual(sys1);
      expect(msgs3[0].content).toEqual(msgs1[0].content);
      expect(msgs3[2].content).toEqual(msgs2[2].content);
      expect(msgs3[4].content).toHaveLength(1);
    } finally {
      await cleanup();
    }
  });

  it("clears pending semantic state when context runs without event.messages", async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/context/semantic")) {
        return new Response(
          JSON.stringify({ context: "## Relevant Past Work (semantic match)\n\n### Fallback Match", count: 1 }),
          { status: 200 },
        );
      }
      if (url.includes("/api/context/inject")) {
        return new Response("V2 stable recency context", { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const host = createRecordingV2Host();
    const cleanup = await setupV2(host.context, { resubscribeDelayMs: 5 });
    try {
      const promptHook = host.sessionHooks.get("prompt")!;
      const contextHook = host.sessionHooks.get("context")!;

      await promptHook({ sessionID: "v2-fallback", prompt: { text: "Prompt on a host without event.messages" } });
      const sysFallback = [{ type: "text", text: "base" }];
      await contextHook({ sessionID: "v2-fallback", system: sysFallback });
      expect(sysFallback[1].text).toContain("### Fallback Match");

      // A later call with messages (without a new prompt) must not re-bind the already-consumed turn.
      const sysLater = [{ type: "text", text: "base" }];
      const msgsLater = [{ id: "m1", role: "user", content: [{ type: "text", text: "Synthetic notice" }] }];
      await contextHook({ sessionID: "v2-fallback", system: sysLater, messages: msgsLater });
      expect(msgsLater[0].content).toHaveLength(1);
    } finally {
      await cleanup();
    }
  });

  it("preserves subagent memory injection and capture by default when skip settings are off", async () => {
    let injectCalls = 0;
    let initCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/context/inject")) {
        injectCalls++;
        return new Response("V2 stable recency context", { status: 200 });
      }
      if (url.includes("/api/sessions/init")) {
        initCalls++;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const host = createRecordingV2Host();
    host.context.session!.get = async ({ sessionID }) =>
      sessionID === "ses_child_default" ? { parentID: "ses_root" } : {};
    const cleanup = await setupV2(host.context, { resubscribeDelayMs: 5 });
    try {
      const promptHook = host.sessionHooks.get("prompt")!;
      const contextHook = host.sessionHooks.get("context")!;
      await promptHook({ sessionID: "ses_child_default", prompt: { text: "Subagent prompt with defaults off" } });
      const sys = [{ type: "text", text: "base" }];
      await contextHook({ sessionID: "ses_child_default", system: sys, messages: [{ id: "m1", role: "user", content: [{ type: "text", text: "hi" }] }] });
      expect(injectCalls).toBe(1);
      expect(initCalls).toBe(1);
      expect(sys).toHaveLength(2);
    } finally {
      await cleanup();
    }
  });

  it("skips global memory/semantic injection on child sessions when CLAUDE_MEM_SKIP_SUBAGENT_CONTEXT is true", async () => {
    writeFileSync(
      join(tempDataDir, "settings.json"),
      JSON.stringify({
        CLAUDE_MEM_SEMANTIC_INJECT: "true",
        CLAUDE_MEM_SKIP_SUBAGENT_CONTEXT: "true",
      }),
    );

    let injectCalls = 0;
    let semanticCalls = 0;
    let getCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/context/inject")) {
        injectCalls++;
        return new Response("V2 stable recency context", { status: 200 });
      }
      if (url.includes("/api/context/semantic")) {
        semanticCalls++;
        return new Response(
          JSON.stringify({ context: "## Relevant Past Work (semantic match)\n\n### Root Match", count: 1 }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const host = createRecordingV2Host();
    host.context.session!.get = async ({ sessionID }) => {
      getCalls++;
      if (sessionID === "ses_child" || sessionID === "ses_child_lazy") return { parentID: "ses_root" };
      if (sessionID === "ses_whitespace") return { parentID: "   " };
      if (sessionID === "ses_fail") throw new Error("host unavailable");
      return { parentID: null };
    };

    const cleanup = await setupV2(host.context, { resubscribeDelayMs: 5 });
    try {
      const promptHook = host.sessionHooks.get("prompt")!;
      const contextHook = host.sessionHooks.get("context")!;

      // 1. Child session (prompt -> context): no inject, no semantic
      await promptHook({ sessionID: "ses_child", prompt: { text: "Investigate module X for parent task" } });
      const childSys = [{ type: "text", text: "base" }];
      const childMsgs = [{ id: "m1", role: "user", content: [{ type: "text", text: "Investigate module X for parent task" }] }];
      await contextHook({ sessionID: "ses_child", system: childSys, messages: childMsgs });
      expect(injectCalls).toBe(0);
      expect(semanticCalls).toBe(0);
      expect(childSys).toEqual([{ type: "text", text: "base" }]);
      expect(childMsgs[0].content).toHaveLength(1);

      // 2. Child session with context-before-prompt + stale memory block: stripped, no inject
      const lazySys = [
        { type: "text", text: "base" },
        { type: "text", text: "<claude-mem-context>\nstale\n</claude-mem-context>" },
      ];
      await contextHook({ sessionID: "ses_child_lazy", system: lazySys, messages: [{ id: "m1", role: "user", content: [{ type: "text", text: "start" }] }] });
      expect(lazySys).toEqual([{ type: "text", text: "base" }]);
      expect(injectCalls).toBe(0);

      // 3. Whitespace parentID and rejecting session.get() fail open as root
      const wsSys = [{ type: "text", text: "base" }];
      await contextHook({ sessionID: "ses_whitespace", system: wsSys, messages: [{ id: "m1", role: "user", content: [{ type: "text", text: "hi" }] }] });
      expect(wsSys).toHaveLength(2);
      const failSys = [{ type: "text", text: "base" }];
      await contextHook({ sessionID: "ses_fail", system: failSys, messages: [{ id: "m1", role: "user", content: [{ type: "text", text: "hi" }] }] });
      expect(failSys).toHaveLength(2);

      // 4. Root session keeps full inject + semantic recall
      await promptHook({ sessionID: "ses_root", prompt: { text: "Root prompt long enough for semantic recall" } });
      const rootSys = [{ type: "text", text: "base" }];
      const rootMsgs = [{ id: "m1", role: "user", content: [{ type: "text", text: "Root prompt long enough for semantic recall" }] }];
      await contextHook({ sessionID: "ses_root", system: rootSys, messages: rootMsgs });
      expect(rootSys).toHaveLength(2);
      expect(rootMsgs[0].content).toHaveLength(2);
      expect(semanticCalls).toBe(1);

      // 5. session.deleted purges cached child status
      const callsBeforeDelete = getCalls;
      await contextHook({ sessionID: "ses_child", system: [{ type: "text", text: "base" }], messages: [{ id: "m1", role: "user", content: [{ type: "text", text: "again" }] }] });
      expect(getCalls).toBe(callsBeforeDelete);
      host.emitBus({ type: "session.deleted", data: { sessionID: "ses_child" }, location: { directory: "/repo-v2" } });
      await new Promise((resolve) => setTimeout(resolve, 10));
      await contextHook({ sessionID: "ses_child", system: [{ type: "text", text: "base" }], messages: [{ id: "m1", role: "user", content: [{ type: "text", text: "after delete" }] }] });
      expect(getCalls).toBe(callsBeforeDelete + 1);
    } finally {
      await cleanup();
    }
  });

  function recordWorkerRequestsWithChildOptOuts(): string[] {
    writeFileSync(join(tempDataDir, "settings.json"), JSON.stringify({
      CLAUDE_MEM_SEMANTIC_INJECT: "true",
      CLAUDE_MEM_SKIP_SUBAGENT_CONTEXT: "true",
      CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS: "true",
    }));
    const requests: string[] = [];
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
      requests.push(new URL(input instanceof Request ? input.url : String(input)).pathname);
      return Response.json({ ok: true, context: "", count: 0 });
    }) as unknown as typeof fetch;
    return requests;
  }

  it("keeps child opt-outs when a later prompt cannot read the session", async () => {
    const requests = recordWorkerRequestsWithChildOptOuts();
    const host = createRecordingV2Host();
    let reads = 0;
    host.context.session!.get = async () => {
      if (++reads === 1) return { parentID: "parent" };
      throw new Error("session temporarily unavailable");
    };
    const cleanup = await setupV2(host.context);
    try {
      const prompt = host.sessionHooks.get("prompt")!;
      await prompt({ sessionID: "child", prompt: { text: "Review the pending database migration" } });
      await prompt({ sessionID: "child", prompt: { text: "Verify the migration on a second branch" } });
      expect(requests).toEqual([]);
      await prompt({ sessionID: "unseen", prompt: { text: "Check the new migration on another checkout" } });
      expect(requests).toContain("/api/sessions/init");
      expect(requests).toContain("/api/context/semantic");
    } finally {
      await cleanup();
    }
  });

  it("uses the child identity learned while context and tool lookups are pending", async () => {
    const requests = recordWorkerRequestsWithChildOptOuts();
    const host = createRecordingV2Host();
    let executeAfter!: (event: unknown) => Promise<void> | void;
    host.context.tool = {
      hook: async (name: string, cb: (event: unknown) => Promise<void> | void) => {
        if (name === "execute.after") executeAfter = cb;
        return { dispose: async () => {} };
      },
    } as OpenCodePluginContextV2["tool"];
    let finish!: (value: undefined) => void;
    const pending = new Promise<undefined>((resolve) => { finish = resolve; });
    let reads = 0;
    host.context.session!.get = async () => ++reads <= 2 ? pending : { parentID: "parent" };
    const cleanup = await setupV2(host.context);
    try {
      const sessionID = "overlapping-child";
      const system = [{ type: "text", text: "base" }];
      const context = host.sessionHooks.get("context")!({ sessionID, system });
      const tool = executeAfter({ sessionID, tool: "read", input: { path: "/a" }, status: "completed", result: "ok" });
      await host.sessionHooks.get("prompt")!({ sessionID, prompt: { text: "Check this dependency for the parent" } });
      finish(undefined);
      await Promise.all([context, tool]);
      expect(requests).toEqual([]);
      expect(system).toEqual([{ type: "text", text: "base" }]);
    } finally {
      await cleanup();
    }
  });

  it("skips prompt and tool observation capture on child sessions when CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS is true", async () => {
    writeFileSync(
      join(tempDataDir, "settings.json"),
      JSON.stringify({
        CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS: "true",
      }),
    );

    let initCalls = 0;
    let obsCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/sessions/init")) {
        initCalls++;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.includes("/api/sessions/observations")) {
        obsCalls++;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const host = createRecordingV2Host();
    let executeAfter: ((event: unknown) => Promise<void> | void) | undefined;
    host.context.tool = {
      hook: async (name: string, cb: (event: unknown) => Promise<void> | void) => {
        if (name === "execute.after") executeAfter = cb;
        return { dispose: async () => {} };
      },
    } as OpenCodePluginContextV2["tool"];
    host.context.session!.get = async ({ sessionID }) =>
      sessionID === "ses_child_obs" ? { parentID: "ses_root_obs" } : {};

    const cleanup = await setupV2(host.context, { resubscribeDelayMs: 5 });
    try {
      const promptHook = host.sessionHooks.get("prompt")!;
      await promptHook({ sessionID: "ses_child_obs", prompt: { text: "Child session prompt skipped" } });
      await executeAfter!({ sessionID: "ses_child_obs", tool: "read", input: { file_path: "/a" }, result: "ok", status: "completed" });
      expect(initCalls).toBe(0);
      expect(obsCalls).toBe(0);

      await promptHook({ sessionID: "ses_root_obs", prompt: { text: "Root session prompt captured" } });
      await executeAfter!({ sessionID: "ses_root_obs", tool: "read", input: { file_path: "/a" }, result: "ok", status: "completed" });
      expect(initCalls).toBe(1);
      expect(obsCalls).toBe(1);
    } finally {
      await cleanup();
    }
  });
});
