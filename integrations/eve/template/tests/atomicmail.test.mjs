import assert from "node:assert/strict";
import { test } from "node:test";
import atomicmail from "../agent/connections/atomicmail.ts";

const user = { principalType: "user", principalId: "alice", authenticator: "better-auth" };
const resolve = (current) => atomicmail.evaluate({ session: { auth: { current } } });

test("Atomic Mail requires a connector and an individual web sign-in", async (t) => {
  const previous = process.env.ATOMICMAIL_CONNECTOR;
  t.after(() => {
    if (previous === undefined) delete process.env.ATOMICMAIL_CONNECTOR;
    else process.env.ATOMICMAIL_CONNECTOR = previous;
  });

  process.env.ATOMICMAIL_CONNECTOR = " ";
  assert.equal(await resolve(user), null);
  process.env.ATOMICMAIL_CONNECTOR = "test-connector";
  assert.equal(await resolve(null), null);
  assert.equal(await resolve({ ...user, principalId: "" }), null);
  assert.equal(await resolve({ ...user, authenticator: "password" }), null);
  assert.equal(await resolve({ ...user, principalType: "service" }), null);

  const alice = await resolve(user);
  const bob = await resolve({ ...user, principalId: "bob" });
  assert.notEqual(alice.instanceKey, bob.instanceKey);
  assert.equal(alice.url, "https://mcp.atomicmail.ai/mcp");
  assert.deepEqual(alice.tools.allow, ["search_messages", "read_message"]);
});
