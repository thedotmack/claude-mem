import { describe, expect, it } from "vitest";
import { resolveInternalProjectorUrl } from "../src/index";

// INTERNAL_PROJECTOR_URL receives `Authorization: Bearer
// <CMEM_INTERNAL_PROJECTOR_SECRET>` on every projection drain, so it gets the
// same rule as FORWARD_ORIGIN and TOKEN_VERIFY_URL: https, or http only for a
// loopback host, with no query, fragment or credentials. A malformed value is
// a configuration fault, never a URL to send the secret to.

describe("INTERNAL_PROJECTOR_URL", () => {
	it("treats an empty or whitespace-only value as not configured", () => {
		expect(resolveInternalProjectorUrl(undefined)).toBeNull();
		expect(resolveInternalProjectorUrl("")).toBeNull();
		expect(resolveInternalProjectorUrl("   ")).toBeNull();
	});

	it("accepts https and loopback http, normalizing a trailing slash", () => {
		expect(resolveInternalProjectorUrl("https://projector.example/api/v1/")).toBe("https://projector.example/api/v1");
		expect(resolveInternalProjectorUrl("http://127.0.0.1:8787/project")).toBe("http://127.0.0.1:8787/project");
		expect(resolveInternalProjectorUrl("http://localhost:8787/project")).toBe("http://localhost:8787/project");
		expect(resolveInternalProjectorUrl("http://[::1]:8787/project")).toBe("http://[::1]:8787/project");
	});

	it.each([
		["plain http to a non-loopback host", "http://projector.example/api"],
		["a query string", "https://projector.example/api?token=1"],
		["a fragment", "https://projector.example/api#frag"],
		["embedded credentials", "https://user:pass@projector.example/api"],
		["an unparseable value", "not a url"],
		["an ftp URL", "ftp://projector.example/api"],
	])("rejects %s", (_label, url) => {
		expect(() => resolveInternalProjectorUrl(url)).toThrow(/INTERNAL_PROJECTOR_URL/);
	});

	it("answers 500 sync_hub_misconfigured when the projector URL is unusable", async () => {
		const { default: worker } = await import("../src/index");
		const response = await worker.fetch(
			new Request("https://hub.example/v1/sync/ops", { method: "POST" }),
			{
				FORWARD_ORIGIN: "",
				INTERNAL_PROJECTOR_URL: "http://projector.example/api",
				CMEM_INTERNAL_PROJECTOR_SECRET: "test-projector-secret",
			} as unknown as Env,
			{} as ExecutionContext,
		);
		expect(response.status).toBe(500);
		expect(await response.json()).toMatchObject({
			error: expect.stringContaining("sync_hub_misconfigured"),
		});
	});
});
