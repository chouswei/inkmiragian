import assert from "node:assert/strict";
import { test } from "node:test";
import { Refusal, scrub } from "../src/errors.js";
import { assertRelayInput, redact, relayCall } from "../src/relay.js";
import { parseStamp } from "../src/stamp.js";
import { fakeDesk } from "./helpers.js";

test("INK-R11 relay: an allowlisted read passes and reaches the desk once", async () => {
  const calls: Array<[string, unknown]> = [];
  const r = await relayCall(fakeDesk({ calls }), ["s3cret-value"], "ask", { question: "what is the rev?" });
  assert.deepEqual(r, { ok: true, tool: "ask" });
  assert.equal(calls.length, 1);
});

test("INK-R11 INK-R12 relay: a mutating or unknown call is refused notReadOnly and never reaches the desk", async () => {
  const calls: Array<[string, unknown]> = [];
  for (const t of ["stageEdit", "saveDesk", "stageDelta", "propose", "anything"]) {
    await assert.rejects(relayCall(fakeDesk({ calls }), [], t, {}), (e: Refusal) => e.code === "notReadOnly", t);
  }
  assert.equal(calls.length, 0);
});

test("INK-R21 relay: repo, branch, git and key material in the input is refused", async () => {
  const bad: Array<Record<string, unknown>> = [
    { repoUrl: "x" }, { branch: "main" }, { nested: { gitToken: "t" } }, { apiKey: "k" }, { authorization: "Bearer x" },
    { q: "see https://github.com/acme/secret-repo" }, { q: "git@example.com:a/b.git" }, { q: "ghp_abcdefghijklmnop" }, { list: [{ remote: "origin" }] },
    { branchname: "feat/v1" }, { repourl: "x" }, { bearer: "opaque" }, { Cookie: "s=1" }, { gitRef: "x" },
  ];
  for (const a of bad) assert.throws(() => assertRelayInput(a), (e: Refusal) => e.code === "usage", JSON.stringify(a));
  assert.doesNotThrow(() => assertRelayInput({ question: "which parts are unallocated?", limit: 5 }));
  await assert.rejects(relayCall(fakeDesk(), [], "ask", { repoUrl: "x" }), (e: Refusal) => e.code === "usage");
});

test("INK-R17 relay: held secrets and key-shaped strings are removed from a reply and from error text", () => {
  const out = JSON.stringify(redact({ a: "tok-1234567890 inside", b: ["se_live_abcdefghijklmno"] }, ["tok-1234567890"]));
  assert.ok(!out.includes("tok-1234567890") && !out.includes("se_live_"));
  assert.ok(!scrub("failed with Bearer tok-1234567890", ["tok-1234567890"]).includes("tok-1234567890"));
});

test("INK-R24 relay: a stub adapter refuses adapterStub", async () => {
  const { connectEndleaf } = await import("../src/adapters/stubs.js");
  const d = await connectEndleaf({} as never);
  await assert.rejects(relayCall(d, [], "ask", {}), (e: Refusal) => e.code === "adapterStub");
});

test("INK-R18 stamp: unknown lines are ignored, desk and stampVersion are optional", () => {
  const sha = "a".repeat(64);
  assert.deepEqual(parseStamp(`projectId: p\nrev: r\nsha256: ${sha}\nfuture: 1\n`), { projectId: "p", rev: "r", sha256: sha, files: [] });
  assert.deepEqual(parseStamp(`projectId: p\nrev: r\nsha256: ${sha}\ndesk: endleaf\nstampVersion: 1\n`), { projectId: "p", rev: "r", sha256: sha, files: [], desk: "endleaf", stampVersion: 1 });
  assert.equal(parseStamp(`projectId: p\nrev: r\nsha256: nothex\n`), null);
});
