import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import type { AccountDeps, FetchLike } from "../src/account.js";
import type { Deps } from "../src/app.js";
import type { ClientFs, DeskClient, Runner } from "../src/core.js";
import { Refusal } from "../src/errors.js";
import { sha256Hex } from "../src/stamp.js";
import { FileSecretStore } from "../src/store.js";
import { zipStore } from "../src/zip.js";

export const FILE = "models/Root.sysml";
export const BODY = Buffer.from("package Root {}\n");
export const SHA = sha256Hex(BODY);

export const tmp = (p = "ink-"): Promise<string> => mkdtemp(join(tmpdir(), p));

export function memFs(init: Record<string, string> = {}) {
  const files = new Map<string, Buffer>(Object.entries(init).map(([k, v]) => [k, Buffer.from(v)]));
  const fs: ClientFs = { read: async (p) => files.get(p) ?? null, write: async (p, d) => void files.set(p, Buffer.from(d)) };
  return { files, fs };
}

export function fakeDesk(over: Partial<{ sha: string | null; data: Buffer; empty: boolean; calls: Array<[string, unknown]> }> = {}) {
  const data = over.data ?? BODY;
  const desk: DeskClient = {
    id: "sysmledge",
    stampPath: "sysml-models/.desk-rev",
    appliedPath: (f) => `sysml-models/${f}`,
    readOnlyCalls: ["rev_status", "ask", "gql", "pin_map", "guide"],
    status: async () => ({ projectId: "p1", rev: "abcdef0123456789", fileSha256: over.sha === undefined ? sha256Hex(data) : over.sha }),
    exportFile: async () => {
      if (over.empty) throw new Refusal("emptyExport", "empty");
      return data;
    },
    listFiles: async () => [FILE],
    callTool: async (n, a) => {
      over.calls?.push([n, a]);
      return { ok: true, tool: n };
    },
  };
  return desk;
}

/** A desk with several files at one rev. `files` maps desk path to bytes. */
export function multiDesk(files: Record<string, string>, rev = "abcdef0123456789"): DeskClient {
  const base = fakeDesk();
  const bytes = (f: string) => (f in files ? Buffer.from(files[f]!) : null);
  return {
    ...base,
    status: async (f) => ({ projectId: "p1", rev, fileSha256: bytes(f) ? sha256Hex(bytes(f)!) : null }),
    exportFile: async (f) => bytes(f) ?? Promise.reject(new Refusal("emptyExport", "no such file")),
    listFiles: async () => Object.keys(files),
  };
}

export function recorder(over: Partial<Record<string, string>> = {}) {
  const calls: string[] = [];
  const run: Runner = async (cmd, args) => {
    const line = `${cmd} ${args.join(" ")}`;
    calls.push(line);
    for (const [k, v] of Object.entries(over)) if (line.startsWith(k)) return v ?? "";
    return cmd === "gh" ? "https://github.com/x/y/pull/1" : "";
  };
  return { calls, run };
}

/** A local stub of the account service (INK-R29 is an unbuilt dependency): RFC 8628 device flow on 127.0.0.1. */
export interface StubAccount {
  url: string;
  close(): Promise<void>;
  state: { pendingPolls: number; slowDown: boolean; deny: boolean; expire: boolean; revoked: string[]; refreshCount: number; accessTtlSec: number; desks: unknown[]; seen: string[] };
  approve(): void;
  issued: { access: string; refresh: string };
}

export async function stubAccount(faceUrl = "https://face.example"): Promise<StubAccount> {
  const state = { pendingPolls: 1, slowDown: false, deny: false, expire: false, revoked: [] as string[], refreshCount: 0, accessTtlSec: 3600, desks: [{ desk: "sysmledge", adapter: "sysmledge", faceUrl, projectId: "p1" }] as unknown[], seen: [] as string[] };
  let approved = false;
  let n = 0;
  const issued = { access: "acc-token-0000000001", refresh: "ref-token-0000000001" };
  const json = (res: import("node:http").ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const body = async (req: IncomingMessage) => {
    const c: Buffer[] = [];
    for await (const x of req) c.push(x as Buffer);
    return new URLSearchParams(Buffer.concat(c).toString("utf8"));
  };
  const server: Server = createServer(async (req, res) => {
    state.seen.push(`${req.method} ${req.url}`);
    if (req.url === "/oauth/device_authorization") {
      return json(res, 200, { device_code: "dev-code-xyz", user_code: "ABCD-1234", verification_uri: "https://account.example/device", expires_in: 600, interval: 1 });
    }
    if (req.url === "/oauth/token") {
      const f = await body(req);
      if (f.get("grant_type") === "refresh_token") {
        if (f.get("refresh_token") !== issued.refresh) return json(res, 400, { error: "invalid_grant" });
        state.refreshCount++;
        n++;
        issued.access = `acc-token-${String(n).padStart(10, "0")}x`;
        return json(res, 200, { access_token: issued.access, refresh_token: issued.refresh, expires_in: state.accessTtlSec });
      }
      if (state.expire) return json(res, 400, { error: "expired_token" });
      if (state.deny) return json(res, 400, { error: "access_denied" });
      if (state.slowDown) {
        state.slowDown = false;
        return json(res, 400, { error: "slow_down" });
      }
      if (!approved && state.pendingPolls-- > 0) return json(res, 400, { error: "authorization_pending" });
      return json(res, 200, { access_token: issued.access, refresh_token: issued.refresh, expires_in: state.accessTtlSec });
    }
    if (req.url === "/oauth/revoke") {
      const f = await body(req);
      state.revoked.push(f.get("token") ?? "");
      return json(res, 200, {});
    }
    if (req.url === "/v1/entitlements") {
      const auth = req.headers.authorization ?? "";
      if (auth !== `Bearer ${issued.access}`) return json(res, 401, { error: "invalid_token" });
      return json(res, 200, { account: "alice@example.test", desks: state.desks });
    }
    json(res, 404, {});
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    state,
    issued,
    approve: () => void (approved = true),
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

export const realFetch: FetchLike = async (url, init) => {
  const r = await fetch(url, init);
  return { status: r.status, json: () => r.json() as Promise<unknown> };
};

export async function accountDeps(dir: string, over: Partial<AccountDeps> = {}): Promise<AccountDeps & { said: string[] }> {
  const said: string[] = [];
  return { dir, store: new FileSecretStore(join(dir, "secrets")), fetch: realFetch, sleep: async () => {}, now: () => Date.now(), say: (l) => void said.push(l), said, ...over };
}

/** A real git repo with a local bare remote standing in for GitHub, and a `gh` stub that only prints a URL. */
export async function gitRepo() {
  const root = await tmp("ink-git-");
  const work = join(root, "work");
  const remote = join(root, "remote.git");
  const g = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { encoding: "utf8" }).trim();
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  await mkdir(work, { recursive: true });
  g(work, "init", "-q", "-b", "main");
  await writeFile(join(work, "README.md"), "seed\n");
  g(work, "add", "README.md");
  g(work, "commit", "-q", "-m", "seed");
  g(work, "remote", "add", "origin", remote);
  g(work, "push", "-q", "-u", "origin", "main");
  const ghLog = join(root, "gh.log");
  const bin = join(root, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "gh"), `#!/bin/sh\necho "$@" >> ${ghLog}\necho https://github.com/example/repo/pull/7\n`, { mode: 0o755 });
  const fsx: ClientFs = {
    read: (p) => readFile(join(work, p)).catch(() => null),
    write: async (p, d) => {
      await mkdir(dirname(join(work, p)), { recursive: true });
      await writeFile(join(work, p), d);
    },
  };
  const run: Runner = async (cmd, args) => {
    const { execFile } = await import("node:child_process");
    return new Promise((res, rej) =>
      execFile(cmd, args, { cwd: work, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" } }, (e, out) => (e ? rej(e) : res(out.trim()))),
    );
  };
  return { root, work, remote, g: (...a: string[]) => g(work, ...a), gRemote: (...a: string[]) => g(remote, ...a), fs: fsx, run, ghLog };
}

/** A fake SysMLEdge face (MCP over HTTP on 127.0.0.1) that logs every request. Stands in for the sandbox face. */
export async function fakeFace(opts: { token: string; file?: () => Buffer; zip?: () => Buffer }) {
  const log: Array<{ auth: string; body: string }> = [];
  let rev = "1111aaaa0001";
  let data = opts.file ? opts.file() : BODY;
  const mk = (): McpServer => {
    const s = new McpServer({ name: "fake-face", version: "0" });
    const out = (o: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(o) }] });
    s.registerTool("rev_status", { inputSchema: { file: z.string().optional(), projectId: z.string().optional() } }, async () => out({ projectId: "p1", "rev.sha": rev, file: { sha256: sha256Hex(data) } }));
    s.registerTool("exportDesk", { inputSchema: { projectId: z.string().optional() } }, async () => out({ zipBase64: (opts.zip ? opts.zip() : zipStore([{ name: `sysml-models/${FILE}`, data }])).toString("base64") }));
    s.registerTool("ask", { inputSchema: { question: z.string().optional(), projectId: z.string().optional() } }, async (a: { question?: string }) => out({ answer: `echo ${a.question ?? ""}`, leak: opts.token }));
    s.registerTool("stageEdit", { inputSchema: { projectId: z.string().optional() } }, async () => out({ staged: true }));
    return s;
  };
  const server = createServer(async (req, res) => {
    const c: Buffer[] = [];
    for await (const x of req) c.push(x as Buffer);
    const raw = Buffer.concat(c).toString("utf8");
    log.push({ auth: String(req.headers.authorization ?? ""), body: raw });
    if (req.headers.authorization !== `Bearer ${opts.token}`) {
      res.writeHead(401, { "content-type": "application/json" });
      return void res.end(JSON.stringify({ error: "unauthorized" }));
    }
    const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => void t.close());
    await mk().connect(t);
    await t.handleRequest(req, res, raw ? JSON.parse(raw) : undefined);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    log,
    setDesk: (b: Buffer, r: string) => {
      data = b;
      rev = r;
    },
    close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))),
  };
}

export function depsFor(over: Partial<Deps> & { account: AccountDeps }): Deps {
  const { fs } = memFs();
  return { env: {}, fs, run: recorder().run, connect: async () => Promise.reject(new Error("no connect")), ...over };
}
