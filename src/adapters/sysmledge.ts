import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { assertSafeUrl } from "../config.js";
import type { DeskClient } from "../core.js";
import { Refusal, scrub } from "../errors.js";
import { unzipStore } from "../zip.js";
import type { ResolvedDesk } from "../account.js";
import { VERSION } from "../version.js";

/** INK-R23: the desk reads desk_call may relay. Everything else, including every writing tool, is refused. */
export const SYSMLEDGE_READ_ONLY = ["rev_status", "ask", "gql", "pin_map", "guide"] as const;

/** Maps an HTTP status carried by an MCP transport error to a refusal code. */
function mapTransportError(e: unknown): Error {
  const code = (e as { code?: unknown })?.code;
  // INK-R42: a JSON-RPC invalid params error (-32602) is an argument error; pass its text through, redacted.
  if (code === -32602 || /\binvalid params\b/i.test(e instanceof Error ? e.message : "")) {
    return new Refusal("invalidArguments", scrub(e instanceof Error ? e.message : "invalid arguments"));
  }
  if (code === 401) return new Refusal("tokenExpired", "the desk rejected the credential; run: systemiragian auth login");
  if (code === 403) return new Refusal("entitlementDenied", "the account is not entitled to this desk");
  return e instanceof Error ? e : new Error("desk call failed");
}

/** INK-R38: the desk's own "try again" code. Every call this adapter makes is a read, so a retry is safe. */
export const RETRY_CODE = /^temporarily_unavailable$/i;
export const RETRY_DELAYS_MS = [500, 1500, 4000] as const;
export type Sleep = (ms: number) => Promise<void>;
const realSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** INK-R42: codes and messages that mean the caller's arguments were wrong. */
const ARG_ERROR = /invalid[_ ]?arguments?|invalid[_ ]?params?|missing required|required argument|invalid_type|unrecognized_keys?/i;

/** The reply text of one tool call, parsed as JSON; throws on isError. Retries `temporarily_unavailable` with backoff (INK-R38). */
export async function callJson(client: Client, projectId: string | undefined, name: string, args: Record<string, unknown>, sleep: Sleep = realSleep): Promise<Record<string, unknown>> {
  for (let attempt = 0; ; attempt++) {
    let r: { content?: Array<{ type: string; text?: string }>; isError?: boolean };
    try {
      // projectId last: an agent cannot point a relayed call at a project other than the linked one.
      // A caller-supplied projectId is always dropped, so a link without a project cannot be steered either.
      const { projectId: _ignored, ...rest } = args;
      r = (await client.callTool({ name, arguments: { ...rest, ...(projectId ? { projectId } : {}) } })) as typeof r;
    } catch (e) {
      throw mapTransportError(e);
    }
    const text = r.content?.[0]?.text ?? "";
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // INK-R42: a plain-text error reply is the desk's own message (e.g. an argument error); do not mask it.
      if (r.isError && text.trim()) throw new Refusal("invalidArguments", scrub(text.trim()));
      throw new Error(`${name}: unreadable reply`);
    }
    if (!r.isError) return body;
    const c = String(body.code ?? body.error ?? "error");
    if (RETRY_CODE.test(c) && attempt < RETRY_DELAYS_MS.length) {
      await sleep(RETRY_DELAYS_MS[attempt]!);
      continue;
    }
    if (ARG_ERROR.test(c) || ARG_ERROR.test(String(body.message ?? ""))) {
      throw new Refusal("invalidArguments", scrub(String(body.message ?? body.detail ?? c)));
    }
    if (/unauthor|forbidden|entitle/i.test(c)) throw new Refusal("entitlementDenied", `${name} refused: ${c}`);
    throw new Error(`${name} refused: ${c}`);
  }
}

/** Desk sharing ticket file inside the export zip (SysMLEdge 0.13.0, #377). */
export const DESK_ACCESS_PATH = ".sysmledge/desk-access.json";

/**
 * INK-R23. SysMLEdge adapter over the face's MCP HTTP endpoint with the Bearer credential (account token or
 * legacy desk key). Ported from SysMLEdge src/client/mcp-desk.ts: rev_status (with `file`) and exportDesk.
 */
export async function connectSysmledge(r: ResolvedDesk, o: { sleep?: Sleep } = {}): Promise<DeskClient & { close(): Promise<void> }> {
  const sleep = o.sleep ?? realSleep;
  const base = assertSafeUrl(r.link.faceUrl).toString();
  const url = new URL(base.replace(/\/+$/, "") + (base.includes("/mcp") ? "" : "/mcp"));
  const transport = new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${r.bearer}` } } });
  const client = new Client({ name: "systemiragian", version: VERSION });
  try {
    await client.connect(transport);
  } catch (e) {
    throw mapTransportError(e);
  }
  const projectId = r.link.projectId;
  // One export per connection, so a multi-file pull downloads the desk once.
  let cached: Promise<ReturnType<typeof unzipStore>> | null = null;
  const exportEntries = () =>
    (cached ??= (async () => {
      const b = await callJson(client, projectId, "exportDesk", {}, sleep);
      const zip = Buffer.from(String(b.zipBase64 ?? ""), "base64");
      if (zip.length === 0) throw new Refusal("emptyExport", "the desk returned an empty export; nothing was written");
      const entries = unzipStore(zip);
      if (entries.length === 0) throw new Refusal("emptyExport", "the export zip has no entry; nothing was written");
      return entries;
    })());
  return {
    id: "sysmledge",
    stampPath: "sysml-models/.desk-rev",
    appliedPath: (file) => `sysml-models/${file}`,
    readOnlyCalls: SYSMLEDGE_READ_ONLY,
    async status(file) {
      const b = await callJson(client, projectId, "rev_status", { file }, sleep);
      const f = b.file as { sha256?: string | null } | undefined;
      return { projectId: String(b.projectId), rev: String(b["rev.sha"]), fileSha256: f?.sha256 ?? null };
    },
    async listFiles() {
      // INK-R08: not dotfiles (the stamp) and not proposals/ (the desk's staged work).
      return (await exportEntries())
        .map((e) => e.name)
        .filter((n) => n.startsWith("sysml-models/") && !n.slice(13).startsWith(".") && !n.slice(13).startsWith("proposals/"))
        .map((n) => n.slice(13));
    },
    async deskAccess() {
      const hit = (await exportEntries()).find((e) => e.name === DESK_ACCESS_PATH);
      return hit && hit.data.length > 0 ? { path: DESK_ACCESS_PATH, data: hit.data } : null;
    },
    async exportFile(file) {
      const entries = await exportEntries();
      const name = `sysml-models/${file}`;
      const hit = entries.find((e) => e.name === name);
      if (!hit) throw new Refusal("emptyExport", `the export has no ${name}; nothing was written`);
      return hit.data;
    },
    callTool: (name, args) => callJson(client, projectId, name, args, sleep),
    close: () => client.close(),
  };
}
