// INK-R141, INK-R142: shared helpers of the black-box parity and performance scripts. Loopback fakes only.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("../..", import.meta.url));
export const NODE_BUILD = [process.execPath, join(ROOT, "dist", "bin.js")];
export const GRAPH_ID = "graph-for-tests";
export const GATEWAY_TOKEN = "gateway-credential-for-tests-0001";
export const DESK_KEY = "desk-key-under-test-0001";
const TIMEOUT_MS = 60_000;

export const sha256 = (data) => createHash("sha256").update(data).digest("hex");
export const tmp = (prefix = "parity-") => mkdtemp(join(tmpdir(), prefix));

/** A clean environment for one build: its own home and configuration, the file key store. */
export async function cleanEnv(extra = {}) {
  const home = await tmp("home-");
  const config = join(home, "cfg");
  await mkdir(config, { recursive: true });
  return { PATH: process.env.PATH ?? "", HOME: home, SYSTEMIRAGIAN_KEYCHAIN: "file", SYSTEMIRAGIAN_CONFIG_DIR: config, ...extra };
}

/** Runs one CLI command to its end. */
export function cli(command, args, { cwd, env, stdin = "" }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command[0], [...command.slice(1), ...args], { cwd, env });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), TIMEOUT_MS);
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(stdin);
  });
}

/** One `mcp` process over stdio. */
export async function mcp(command, { cwd, env }) {
  const child = spawn(command[0], [...command.slice(1), "mcp"], { cwd, env, stdio: ["pipe", "pipe", "ignore"] });
  const waiting = new Map();
  let next = 0;
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    waiting.get(message.id)?.({ message, bytes: Buffer.byteLength(line) + 1 });
    waiting.delete(message.id);
  });
  child.on("close", () => {
    for (const done of waiting.values()) done(undefined);
  });
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++next;
      const timer = setTimeout(() => reject(new Error(`${method}: no reply in ${TIMEOUT_MS} ms`)), TIMEOUT_MS);
      waiting.set(id, (reply) => {
        clearTimeout(timer);
        if (reply) resolve(reply);
        else reject(new Error(`${method}: the process ended without a reply`));
      });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "parity", version: "0" } });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  return {
    pid: child.pid,
    request,
    /** A tool call: its text, isError and the byte length of the response line. */
    async call(name, args = {}) {
      const { message, bytes } = await request("tools/call", { name, arguments: args });
      if (!message.result) return { isError: true, text: JSON.stringify(message.error), content: [], bytes };
      return { isError: !!message.result.isError, text: message.result.content[0].text, content: message.result.content, bytes };
    },
    async close() {
      if (child.exitCode !== null) return;
      const closed = new Promise((resolve) => child.once("close", resolve));
      child.stdin.end();
      const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
      await closed;
      clearTimeout(timer);
    },
  };
}

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
const body = async (request) => {
  const chunks = [];
  for await (const c of request) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8");
};
const closer = (server) => () => {
  server.closeAllConnections?.();
  return new Promise((resolve) => server.close(() => resolve()));
};

/** A MemNet gateway that answers the graph id and then replays recorded replies. */
export async function gateway(graphId = GRAPH_ID) {
  const sent = [];
  const replies = [];
  const server = createServer(async (request, response) => {
    const { args, stdin } = JSON.parse(await body(request));
    sent.push({ args, stdin: stdin ?? "" });
    const reply =
      args.join(" ") === "graph id"
        ? { exit_code: 0, stdout: `@GRAPH: ${graphId}|\n`, stderr: "" }
        : (replies.shift() ?? { exit_code: 1, stdout: "", stderr: "@ERR: unexpected request" });
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply));
  });
  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}/gateway`,
    expect: (more) => replies.push(...more),
    left: () => replies.length,
    /** Everything sent since the last call. */
    take: () => sent.splice(0),
    close: closer(server),
  };
}

/** A listener that only counts who connects. */
export async function silent() {
  let connections = 0;
  const server = createTcpServer((socket) => {
    connections += 1;
    socket.destroy();
  });
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}/gateway`, connections: () => connections, close: () => new Promise((r) => server.close(() => r())) };
}

/** A desk's MCP face. `tool(name, args)` returns the reply object. */
export async function desk(tool) {
  const calls = [];
  const server = createServer(async (request, response) => {
    const text = await body(request);
    if (request.method !== "POST" || !request.url.startsWith("/mcp")) return void response.writeHead(405).end();
    const m = JSON.parse(text);
    if (m.id === undefined) return void response.writeHead(202).end();
    let result = {};
    if (m.method === "initialize") {
      result = { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "mock", version: "1" } };
    } else if (m.method === "tools/call") {
      calls.push({ name: m.params.name, args: m.params.arguments });
      result = { content: [{ type: "text", text: JSON.stringify(tool(m.params.name, m.params.arguments)) }], isError: false };
    }
    response
      .writeHead(200, { "content-type": "text/event-stream", "mcp-session-id": "s1" })
      .end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: m.id, result })}\n\n`);
  });
  const port = await listen(server);
  return { face: `http://127.0.0.1:${port}/mcp`, calls, close: closer(server) };
}

/** Links a desk with a key on stdin, as a user does. */
export async function link(command, { cwd, env }, name, face, project) {
  const args = ["auth", "login", "--with-token", "--desk", name, "--adapter", name, "--face", face];
  const r = await cli(command, project ? [...args, "--project", project] : args, { cwd, env, stdin: DESK_KEY });
  if (r.code !== 0) throw new Error(`linking ${name} failed (exit ${r.code}): ${r.stdout}${r.stderr}`);
}

/** An executable that runs one of the Node release's stub applications with a config file (POSIX only). */
export async function stub(dir, name, config) {
  const path = join(dir, name.replace(/\.mjs$/, ""));
  await writeFile(path, `#!/bin/sh\nexec '${process.execPath}' '${join(ROOT, "test", name)}' '${config}' "$@"\n`);
  await chmod(path, 0o700);
  return path;
}

export async function writeFiles(root, files) {
  for (const [name, text] of Object.entries(files)) {
    const path = join(root, name);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, text);
  }
}

/** The gateway settings the Rust build reads (INK-R139, INK-R142). */
export async function configureGateway(env, file = {}) {
  await writeFile(
    join(env.SYSTEMIRAGIAN_CONFIG_DIR, "config.json"),
    JSON.stringify({ memnetGraphId: GRAPH_ID, memnetHostAllowlist: ["127.0.0.1"], ...file }),
  );
}
