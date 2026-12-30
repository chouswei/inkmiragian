/**
 * INK-R127 (VER-92): the Copperleaf public-web link. The real CLI runs as a child process: the desk key is stored by
 * `auth login`, and `circuit digest` resolves the stored link and connects to a mock Copperleaf MCP over HTTPS. The
 * certificate is made for this run and trusted only by that child, through NODE_EXTRA_CA_CERTS. The mock listens on
 * this computer, since a test cannot serve on the public web. pcbcraft-cli and MemNet are stand-ins.
 * Needs `openssl` and a POSIX shell.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { connect, type Server } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { NODE_LABELS } from "../src/circuit/graph.js";
import { fakeMemNet } from "./fake-memnet.js";
import { tmp } from "./helpers.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const STUB = fileURLToPath(new URL("./stub-pcbcraft.mjs", import.meta.url));
const KEY = "Zq7Xv-desk-key-7f3a91c0d2";
const PROJECT_ID = "11111111-2222-3333-4444-555555555555";
/** A key with what JSON and URLs escape: a quote, a backslash, `/`, `+`, a space and a non-ASCII character. */
const HARD_KEY = 'Zq7"k\\v/p+q é-tail9';

const unicodeEscape = (u: string): string => `\\u${u.charCodeAt(0).toString(16).padStart(4, "0")}`;
/** The ways a server may write the key back. */
const WRITINGS: Record<string, (k: string) => string> = {
  literal: (k) => k,
  jsonString: (k) => JSON.stringify(k).slice(1, -1),
  escapedSlash: (k) => JSON.stringify(k).slice(1, -1).replaceAll("/", "\\/"),
  unicodeAll: (k) => k.split("").map((u) => unicodeEscape(u).replace(/[0-9a-f]{4}$/, (h) => h.toUpperCase())).join(""),
  unicodeMixed: (k) => k.split("").map((u, i) => (i % 2 ? unicodeEscape(u) : JSON.stringify(u).slice(1, -1))).join(""),
  uriComponent: (k) => encodeURIComponent(k),
  uriLowerHex: (k) => encodeURIComponent(k).replace(/%[0-9A-F]{2}/g, (h) => h.toLowerCase()),
  formPlus: (k) => new URLSearchParams({ k }).toString().slice(2),
};

let tls: { cert: Buffer; key: Buffer; certPath: string };

before(async () => {
  const dir = await tmp("cl-tls-");
  const certPath = join(dir, "cert.pem");
  const keyPath = join(dir, "key.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1", "-keyout", keyPath, "-out", certPath], { stdio: "ignore" });
  tls = { cert: await readFile(certPath), key: await readFile(keyPath), certPath };
});

const servers: Server[] = [];
after(() => {
  for (const s of servers) {
    (s as Server & { closeAllConnections?(): void }).closeAllConnections?.();
    s.close();
  }
});

async function listen(server: Server, host = "127.0.0.1"): Promise<number> {
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, host, r));
  return (server.address() as { port: number }).port;
}

type Mode = "ok" | "echo" | "pending" | "401" | "403" | "500" | "badHttpReply" | "badToolReply" | "toolError" | "redirectHttps" | "redirectHttp";

interface Seen {
  method: string;
  path: string;
  auth: string;
  tool?: string;
  args?: Record<string, unknown>;
}

interface Rpc {
  id?: number;
  method: string;
  params?: { protocolVersion?: string; name?: string; arguments?: Record<string, unknown> };
}

/** A mock Copperleaf MCP over HTTPS. The failing modes send the key it got back to the client. */
async function mockCopperleaf(mode: Mode, redirectTo = "", write: (key: string) => string = (k) => k) {
  const log: Seen[] = [];
  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    const message = raw ? (JSON.parse(raw) as Rpc) : null;
    const auth = String(req.headers.authorization ?? "");
    const echoed = write(auth.replace("Bearer ", ""));
    const tool = message?.method === "tools/call" ? message.params?.name : undefined;
    log.push({ method: req.method!, path: req.url!, auth, ...(tool ? { tool, args: message!.params!.arguments! } : {}) });
    const end = (status: number, body = "", headers: Record<string, string> = {}): void => void res.writeHead(status, { "content-type": "application/json", ...headers }).end(body);
    if (mode === "401" || mode === "403" || mode === "500") return end(Number(mode), JSON.stringify({ error: `refused ${echoed} ${auth}` }));
    if (mode === "redirectHttps" && req.url === "/mcp") return end(307, "", { location: "/elsewhere" });
    if (mode === "redirectHttp") return end(307, "", { location: redirectTo });
    // The key starts the body, so a parser's error message would quote its first characters.
    if (mode === "badHttpReply") return end(200, `${echoed} is not JSON`);
    if (req.method !== "POST" || !message) return end(405);
    if (message.id === undefined) return end(202);
    const reply = (result: unknown): void => end(200, JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    if (message.method === "initialize") return reply({ protocolVersion: message.params!.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "copperleaf", version: "mock" } });
    const text = (body: unknown, isError = false): void => reply({ content: [{ type: "text", text: typeof body === "string" ? body : JSON.stringify(body) }], isError });
    if (mode === "badToolReply") return text(`${echoed} is not JSON`);
    if (mode === "toolError") return text({ code: `${echoed} refused` }, true);
    // `echo` answers successfully and repeats the key in the fields that reach a result.
    const rev = mode === "echo" ? `rev-${echoed}` : "rev-1";
    if (tool === "rev_status") return text({ rev });
    if (tool === "read_circuit_digest") {
      // A saved snapshot is JSON text inside the reply; its element comes back as a change of the next proposal.
      const circuitSnapshot = JSON.stringify({ [`demo:x ${echoed}`]: `value ${echoed}` });
      const saved = { proposalKind: "readBack", docKey: "demo", circuitSnapshot, boardSnapshot: "{}", bomSnapshot: "{}", findings: [] };
      const waiting = { proposalId: `p-${echoed}`, proposal: { proposalKind: "readBack", docKey: "demo", sourceSha256: `s-${echoed}`, canonicalGraphHash: `g-${echoed}`, changes: [] } };
      return text({ currentRev: rev, savedProposals: mode === "echo" ? [saved] : [], pendingProposals: mode === "pending" ? [waiting] : [] });
    }
    if (tool === "stage_digest_proposal") return text({ proposalId: mode === "echo" ? `p-${echoed}` : "p-1" });
    return text({ code: "unknown_tool" }, true);
  };
  const port = await listen(createHttpsServer({ cert: tls.cert, key: tls.key }, (req, res) => void handle(req, res)));
  return { url: `https://localhost:${port}`, log };
}

/** The CLI writes to a MemNet gateway on loopback http; this one passes each request to the fake serve. */
async function memGateway(port: number): Promise<string> {
  const server = createHttpServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(body.length);
    const socket = connect({ host: "127.0.0.1", port }, () => socket.write(Buffer.concat([head, body])));
    const got: Buffer[] = [];
    socket.on("data", (d: Buffer) => got.push(d));
    socket.on("end", () => res.writeHead(200, { "content-type": "application/json" }).end(Buffer.concat(got).subarray(4)));
  });
  return `http://127.0.0.1:${await listen(server)}`;
}

/** One user's computer: a config directory, the file secret store, the stand-ins and the CLI as its own process. */
async function machine(key = KEY) {
  const dir = await tmp("cl-user-");
  const config = join(dir, "config");
  const netlist = JSON.stringify({
    format: "pcbcraft-netlist/1",
    basis: "schematic",
    project: { id: PROJECT_ID },
    components: [{ id: "component-1", kind: "resistor", reference: "R1", value: "10k", definition: { library: "lib", id: "r", revision: 1 }, units: [{ unit: "a", symbol: "R", sheet: "s1" }], terminals: [{ terminal: "1", name: "1", pads: ["1"] }], package: { library: "lib", id: "0603", revision: 1, footprint: "footprint-1" } }],
    nets: [{ id: null, name: "VCC", terminals: [{ part: "component-1", terminal: "1" }] }],
  });
  const stubConfig = join(dir, "stub.json");
  await writeFile(
    stubConfig,
    JSON.stringify({
      version: "pcbcraft-cli 0.4.0",
      check: { exit: 0, report: { format: "pcbcraft-check/1", erc: { rules: [] }, drc: { violations: [], total: 0 } } },
      replies: {
        "project.export_netlist": { revision: 1, netlist: { files: [{ name: "n.json", contents: netlist }], findings: [] } },
        "project.inspect_variants": { variants: [] },
        "project.bom": { revision: 1, columns: ["Reference", "Value"], rows: [["R1", "10k"]] },
      },
    }),
  );
  const pcbcraft = join(dir, "pcbcraft-cli");
  await writeFile(pcbcraft, `#!/bin/sh\nexec "${process.execPath}" "${STUB}" "${stubConfig}" "$@"\n`, { mode: 0o755 });
  const board = join(dir, "board");
  await mkdir(join(board, "sheets"), { recursive: true });
  await writeFile(join(board, "sheets", "s1.json"), "{}");
  await writeFile(
    join(board, "project.json"),
    JSON.stringify({ format: "pcbcraft-project/87", id: PROJECT_ID, name: "demo", sheets: [{ id: "s1", name: "Main", file: "sheets/s1.json" }], boards: [], components: [{ id: 1, reference: "R1" }] }),
  );
  const mem = await fakeMemNet([...NODE_LABELS]);
  const gateway = await memGateway(mem.port);
  servers.push({ close: () => void mem.close() } as unknown as Server);
  const printed: string[] = [];

  const run = (args: string[], o: { stdin?: string; trustMock?: boolean } = {}) =>
    new Promise<{ code: number | null; stdout: string; body: Record<string, unknown> }>((resolve, reject) => {
      const child = spawn(process.execPath, ["--import", "tsx", join(ROOT, "src", "bin.ts"), ...args], {
        cwd: ROOT,
        env: {
          PATH: process.env["PATH"],
          HOME: dir,
          SYSTEMIRAGIAN_CONFIG_DIR: config,
          SYSTEMIRAGIAN_KEYCHAIN: "file",
          PCBCRAFT_CLI: pcbcraft,
          ...(o.trustMock === false ? {} : { NODE_EXTRA_CA_CERTS: tls.certPath }),
        },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
      child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
      child.on("error", reject);
      child.on("close", (code) => {
        printed.push(stdout, stderr);
        try {
          resolve({ code, stdout, body: JSON.parse(stdout.trim()) as Record<string, unknown> });
        } catch {
          reject(new Error(`the CLI printed no JSON (exit ${code}): ${stderr}`));
        }
      });
      child.stdin.end(o.stdin ?? "");
    });

  const login = (face: string) => run(["auth", "login", "--with-token", "--desk", "copperleaf", "--adapter", "copperleaf", "--face", face, "--project", "cl-1"], { stdin: `${key}\n` });
  const digest = (more: string[], o: { trustMock?: boolean } = {}) => run(["circuit", "digest", board, "--doc", "demo", "--write", "--session", mem.session, "--endpoint", gateway, ...more], o);
  /** The key is nowhere else to read: not printed, not in MemNet, and in no file but the secret store's. */
  const assertKeyUnseen = async (): Promise<void> => {
    const files = await Promise.all(
      (await readdir(dir, { recursive: true, withFileTypes: true }))
        .filter((e) => e.isFile() && e.name !== "desk_copperleaf.secret")
        .map((e) => readFile(join(e.parentPath, e.name), "utf8")),
    );
    // Not even its first characters, as a quoted parse error would show.
    // For the hard key also its two ends, which most writings of it keep.
    const parts = key === KEY ? [KEY.slice(0, 8)] : [...Object.values(WRITINGS).map((w) => w(key).slice(0, 8)), "Zq7", "tail9"];
    for (const text of [...printed, ...files, JSON.stringify(mem.requests), JSON.stringify(mem.nodes)]) {
      for (const part of parts) assert.ok(!text.includes(part), `the key shows in: ${text.slice(0, 300)}`);
    }
  };
  return { config, run, login, digest, assertKeyUnseen };
}

const staged = (log: Seen[]) => log.filter((e) => e.tool === "stage_digest_proposal");

test("INK-R127 VER-92: readBack and --stage connect over HTTPS through the stored link, every request with the desk key as Bearer", async () => {
  for (const more of [["--operation", "readBack"], ["--stage"]]) {
    const mock = await mockCopperleaf("ok");
    const m = await machine();
    assert.equal((await m.login(mock.url)).code, 0);
    assert.equal(mock.log.length, 0);
    const r = await m.digest(more);
    assert.equal(r.code, 0, r.stdout);
    assert.equal(r.body["stagedProposalId"], "p-1");
    assert.equal(r.body["stagedBaseRev"], "rev-1");
    assert.equal(staged(mock.log).length, 1);
    assert.equal(staged(mock.log)[0]!.args!["proposalKind"], "readBack");
    assert.ok(mock.log.some((e) => e.method === "GET"), "the SSE stream request is covered too");
    for (const e of mock.log) assert.equal(e.auth, `Bearer ${KEY}`, `${e.method} ${e.path} ${e.tool ?? ""}`);
    await m.assertKeyUnseen();
  }
});

test("INK-R127 VER-92: a reply that echoes the desk key puts it in no result, proposal or MemNet node", async () => {
  const mock = await mockCopperleaf("echo");
  const m = await machine();
  await m.login(mock.url);
  const r = await m.digest(["--stage"]);
  assert.equal(r.code, 0, r.stdout);
  assert.equal(r.body["stagedProposalId"], "p-[redacted]");
  assert.equal(r.body["stagedBaseRev"], "rev-[redacted]");
  assert.ok(!JSON.stringify(staged(mock.log)[0]!.args).includes(KEY));
  await m.assertKeyUnseen();
});

test("INK-R127 VER-92: refusals, server errors, unreadable replies and connection failures never show the desk key", async () => {
  const cases: Array<[Mode, string, RegExp]> = [
    ["401", "tokenExpired", /rejected the credential/],
    ["403", "entitlementDenied", /may not use/],
    ["500", "error", /Copperleaf call failed/],
    ["badHttpReply", "error", /unreadable reply/],
    ["badToolReply", "error", /rev_status: unreadable reply|read_circuit_digest: unreadable reply/],
    ["toolError", "error", /refused: \[redacted\]/],
  ];
  for (const [mode, code, message] of cases) {
    const mock = await mockCopperleaf(mode);
    const m = await machine();
    await m.login(mock.url);
    const r = await m.digest(["--stage"]);
    assert.notEqual(r.code, 0, mode);
    assert.equal(r.body["code"], code, `${mode}: ${r.stdout}`);
    assert.match(String(r.body["message"]), message, mode);
    assert.equal(staged(mock.log).length, 0, mode);
    await m.assertKeyUnseen();
  }
  // An untrusted certificate, then nothing listening: no certificate check is turned off.
  const untrusted = await mockCopperleaf("ok");
  const m = await machine();
  await m.login(untrusted.url);
  const refused = await m.digest(["--stage"], { trustMock: false });
  assert.notEqual(refused.code, 0);
  assert.match(String(refused.body["message"]), /Copperleaf call failed/);
  assert.equal(untrusted.log.length, 0);
  const gone = createHttpServer();
  const port = await listen(gone);
  await new Promise<void>((r) => gone.close(() => r()));
  await m.login(`https://localhost:${port}`);
  const unreachable = await m.digest(["--stage"]);
  assert.notEqual(unreachable.code, 0);
  assert.match(String(unreachable.body["message"]), /Copperleaf call failed/);
  await m.assertKeyUnseen();
});

for (const [name, write] of Object.entries(WRITINGS)) {
  test(`INK-R127 VER-92: a successful reply that writes the key back (${name}) puts it in no result, proposal or MemNet node`, async () => {
    const mock = await mockCopperleaf("echo", "", write);
    const m = await machine(HARD_KEY);
    assert.equal((await m.login(mock.url)).code, 0);
    const r = await m.digest(["--stage"]);
    assert.equal(r.code, 0, r.stdout);
    for (const e of mock.log) assert.equal(e.auth, `Bearer ${HARD_KEY}`);
    assert.equal(r.body["stagedProposalId"], "p-[redacted]");
    assert.equal(r.body["stagedBaseRev"], "rev-[redacted]");
    const proposal = staged(mock.log)[0]!.args as { baseRev: string; changes: Array<{ elementKey: string; beforeValue?: string }> };
    assert.equal(proposal.baseRev, "rev-[redacted]");
    const change = proposal.changes.find((c) => c.elementKey.startsWith("demo:x "));
    assert.deepEqual([change?.elementKey, change?.beforeValue], ["demo:x [redacted]", "value [redacted]"]);
    await m.assertKeyUnseen();
  });

  test(`INK-R127 VER-92: a pending proposal, a tool error and a server error that write the key back (${name}) do not show it`, async () => {
    const cases: Array<[Mode, string, RegExp]> = [
      ["pending", "pendingProposalConflict", /^proposal p-\[redacted\] is still pending \(source s-\[redacted\], graph g-\[redacted\], /],
      ["toolError", "error", /refused: \[redacted\] refused$/],
      ["500", "error", /Copperleaf call failed: .*refused \[redacted\]/],
    ];
    for (const [mode, code, message] of cases) {
      const mock = await mockCopperleaf(mode, "", write);
      const m = await machine(HARD_KEY);
      await m.login(mock.url);
      const r = await m.digest(["--stage"]);
      assert.notEqual(r.code, 0, mode);
      assert.equal(r.body["code"], code, `${mode}: ${r.stdout}`);
      assert.match(String(r.body["message"]), message, mode);
      await m.assertKeyUnseen();
    }
  });
}

test("INK-R127 VER-92: a key that no HTTP header can carry is stored by login and fails at connect without naming its characters", async () => {
  const mock = await mockCopperleaf("ok");
  const m = await machine("Zq7-desk-€-tail9");
  assert.equal((await m.login(mock.url)).code, 0);
  const r = await m.digest(["--stage"]);
  assert.equal(r.body["message"], "Copperleaf call failed: the desk key cannot be sent in an HTTP header; store the desk key again", r.stdout);
  assert.equal(mock.log.length, 0);
});

test("INK-R127 VER-92: a redirect is not followed, to another path or down to http", async () => {
  const downgraded: string[] = [];
  const http = createHttpServer((req, res) => {
    downgraded.push(`${req.method} ${req.url}`);
    res.writeHead(500).end();
  });
  const target = `http://127.0.0.1:${await listen(http)}/mcp`;
  for (const mode of ["redirectHttps", "redirectHttp"] as const) {
    const mock = await mockCopperleaf(mode, target);
    const m = await machine();
    await m.login(mock.url);
    const r = await m.digest(["--stage"]);
    assert.notEqual(r.code, 0, mode);
    assert.ok(mock.log.length > 0 && mock.log.every((e) => e.path === "/mcp"), mode);
    assert.equal(downgraded.length, 0, mode);
    await m.assertKeyUnseen();
  }
});

/**
 * A plain http server on an address the loopback rule does not cover: this computer's own network address, or
 * 127.0.0.2 on a machine with none. The test reaches it once first, so "no request" means something.
 */
async function plainHttp() {
  const host = Object.values(networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal)?.address ?? "127.0.0.2";
  const seen: string[] = [];
  const port = await listen(
    createHttpServer((req, res) => {
      seen.push(`${req.method} ${req.url} ${req.headers.authorization ?? ""}`);
      res.writeHead(500).end();
    }),
    host,
  );
  const url = `http://${host}:${port}`;
  await (await fetch(url)).arrayBuffer();
  assert.equal(seen.length, 1);
  seen.length = 0;
  return { url, seen };
}

test("INK-R127 INK-R22 VER-92: login refuses a plain http Copperleaf URL that is not loopback with insecureUrl, stores nothing, sends nothing", async () => {
  const plain = await plainHttp();
  const m = await machine();
  for (const face of [plain.url, "http://copperleaf.example.invalid"]) {
    const r = await m.login(face);
    assert.equal(r.code, 1, r.stdout);
    assert.equal(r.body["code"], "insecureUrl");
  }
  await assert.rejects(readFile(join(m.config, "secrets", "desk_copperleaf.secret")), { code: "ENOENT" });
  await assert.rejects(readFile(join(m.config, "desks", "copperleaf.json")), { code: "ENOENT" });
  assert.equal(plain.seen.length, 0);
  await m.assertKeyUnseen();
});

test("INK-R127 INK-R22 VER-92: a stored link edited to plain http is refused at connect with insecureUrl and no request sent", async () => {
  const plain = await plainHttp();
  const m = await machine();
  assert.equal((await m.login("https://copperleaf.example.invalid")).code, 0);
  const file = join(m.config, "desks", "copperleaf.json");
  const link = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  await writeFile(file, JSON.stringify({ ...link, faceUrl: plain.url }));
  for (const more of [["--operation", "readBack"], ["--stage"]]) {
    const r = await m.digest(more);
    assert.equal(r.body["code"], "insecureUrl", r.stdout);
  }
  assert.equal(plain.seen.length, 0);
  await m.assertKeyUnseen();
});
