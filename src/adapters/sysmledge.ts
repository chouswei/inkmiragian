import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { assertSafeUrl } from "../config.js";
import type { DeskClient } from "../core.js";
import { Refusal } from "../errors.js";
import { unzipStore } from "../zip.js";
import type { ResolvedDesk } from "../account.js";

/** INK-R23: the desk reads desk_call may relay. Everything else, including every writing tool, is refused. */
export const SYSMLEDGE_READ_ONLY = ["rev_status", "ask", "gql", "pin_map", "guide"] as const;

/** Maps an HTTP status carried by an MCP transport error to a refusal code. */
function mapTransportError(e: unknown): Error {
  const code = (e as { code?: unknown })?.code;
  if (code === 401) return new Refusal("tokenExpired", "the desk rejected the credential; run: inkmiragian auth login");
  if (code === 403) return new Refusal("entitlementDenied", "the account is not entitled to this desk");
  return e instanceof Error ? e : new Error("desk call failed");
}

/** The reply text of one tool call, parsed as JSON; throws on isError. */
async function callJson(client: Client, projectId: string | undefined, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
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
    throw new Error(`${name}: unreadable reply`);
  }
  if (r.isError) {
    const c = String(body.code ?? body.error ?? "error");
    if (/unauthor|forbidden|entitle/i.test(c)) throw new Refusal("entitlementDenied", `${name} refused: ${c}`);
    throw new Error(`${name} refused: ${c}`);
  }
  return body;
}

/**
 * INK-R23. SysMLEdge adapter over the face's MCP HTTP endpoint with the Bearer credential (account token or
 * legacy desk key). Ported from SysMLEdge src/client/mcp-desk.ts: rev_status (with `file`) and exportDesk.
 */
export async function connectSysmledge(r: ResolvedDesk): Promise<DeskClient & { close(): Promise<void> }> {
  const base = assertSafeUrl(r.link.faceUrl).toString();
  const url = new URL(base.replace(/\/+$/, "") + (base.includes("/mcp") ? "" : "/mcp"));
  const transport = new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${r.bearer}` } } });
  const client = new Client({ name: "inkmiragian", version: "0.1.0" });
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
      const b = await callJson(client, projectId, "exportDesk", {});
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
      const b = await callJson(client, projectId, "rev_status", { file });
      const f = b.file as { sha256?: string | null } | undefined;
      return { projectId: String(b.projectId), rev: String(b["rev.sha"]), fileSha256: f?.sha256 ?? null };
    },
    async listFiles() {
      return (await exportEntries()).map((e) => e.name).filter((n) => n.startsWith("sysml-models/") && !n.slice(13).startsWith(".")).map((n) => n.slice(13));
    },
    async exportFile(file) {
      const entries = await exportEntries();
      const name = `sysml-models/${file}`;
      const hit = entries.find((e) => e.name === name);
      if (!hit) throw new Refusal("emptyExport", `the export has no ${name}; nothing was written`);
      return hit.data;
    },
    callTool: (name, args) => callJson(client, projectId, name, args),
    close: () => client.close(),
  };
}
