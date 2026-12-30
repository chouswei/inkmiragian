import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { loginWithDeskKey } from "../src/account.js";
import { operations } from "../src/app.js";
import { connectDatumleaf } from "../src/adapters/datumleaf.js";
import { connectSysmledge } from "../src/adapters/sysmledge.js";
import { buildServer } from "../src/mcp.js";
import { VERSION } from "../src/version.js";
import { accountDeps, depsFor, fakeDesk, memFs, recorder, tmp } from "./helpers.js";

const pkgVersion = async (): Promise<string> =>
  (JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;

/** A loopback MCP face that records the clientInfo each initialize request carries. */
async function recordingFace() {
  const seen: Array<{ name: string; version: string }> = [];
  const server = createServer(async (req, res) => {
    const c: Buffer[] = [];
    for await (const x of req) c.push(x as Buffer);
    const raw = Buffer.concat(c).toString("utf8");
    try {
      const body = raw ? JSON.parse(raw) : undefined;
      for (const m of Array.isArray(body) ? body : [body]) {
        if (m?.method === "initialize" && m.params?.clientInfo) seen.push(m.params.clientInfo);
      }
    } catch {}
    const s = new McpServer({ name: "fake-face", version: "0" });
    const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => void t.close());
    await s.connect(t);
    await t.handleRequest(req, res, raw ? JSON.parse(raw) : undefined);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}/mcp`, seen, close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))) };
}

test("the MCP server handshake reports the package.json version", async () => {
  const want = await pkgVersion();
  assert.equal(VERSION, want);
  const dir = await tmp();
  const account = await accountDeps(dir);
  await loginWithDeskKey(account, { desk: "sysmledge", adapter: "sysmledge", faceUrl: "https://face.example", projectId: "p1", key: "se_live_versionTestKey000000" });
  const deps = depsFor({ account, fs: memFs().fs, run: recorder().run, connect: async () => ({ ...fakeDesk(), close: async () => {} }) });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildServer(operations(deps)).connect(b);
  const c = new Client({ name: "t", version: "0" });
  await c.connect(a);
  try {
    assert.deepEqual(c.getServerVersion(), { name: "systemiragian", version: want });
  } finally {
    await c.close();
  }
});

test("the SysMLEdge and Datumleaf adapters send the package.json version in their handshake", async () => {
  const want = await pkgVersion();
  const face = await recordingFace();
  try {
    const se = await connectSysmledge({ link: { desk: "sysmledge", adapter: "sysmledge", faceUrl: face.url, projectId: "p1" }, bearer: "throwaway", kind: "legacy" });
    await se.close();
    const dl = await connectDatumleaf({ link: { desk: "datumleaf", adapter: "datumleaf", faceUrl: face.url }, bearer: "", kind: "builtin" });
    await dl.close();
    assert.equal(face.seen.length, 2, JSON.stringify(face.seen));
    for (const info of face.seen) assert.deepEqual(info, { name: "systemiragian", version: want });
  } finally {
    await face.close();
  }
});
