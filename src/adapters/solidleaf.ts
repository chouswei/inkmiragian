/**
 * INK-R84, INK-R85: the proposal-only adapter for the online Solidleaf desk. It reads the desk revision and stages a
 * mechanism digest proposal with the user's own desk key, and calls nothing else: it has no save, commit or merge
 * operation, so every Save stays with a human on the desk.
 *
 * Solidleaf is not deployed yet, so these two calls over MCP on HTTPS are an assumption to confirm against it:
 * `rev_status {projectId}` → `{rev}`, and `stage_digest_proposal` (SolidleafDigestProposal plus the graph) →
 * `{proposalId, baseRev}`, refused with a `code`, an optional `message` (the server's reason, INK-R97) and
 * `conflictingElements`; `staleBase` and `concurrentConflict` are the conflict codes.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ResolvedDesk } from "../account.js";
import { assertSafeUrl } from "../config.js";
import { Refusal, scrub } from "../errors.js";
import { VERSION } from "../version.js";

export interface SolidleafDigestProposal {
  projectId: string;
  baseRev: string;
  docKey: string;
  sourceSha256: string;
  canonicalGraphHash: string;
  solidcraftVersion: string;
  cadFormatVersion: string;
  /** INK-R100: always sent. */
  digestSchemaVersion: "1";
  humanSaveRequired: true;
}

export interface SolidleafStage {
  baseRev(projectId: string): Promise<string>;
  stage(proposal: SolidleafDigestProposal, graph: { nodes: unknown[]; edges: unknown[] }): Promise<{ proposalId: string }>;
  close(): Promise<void>;
}

const clean = (v: unknown, secrets: string[], max = 300): string => scrub(String(v ?? ""), secrets).replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, max);

export async function connectSolidleaf(r: ResolvedDesk): Promise<SolidleafStage> {
  const base = assertSafeUrl(r.link.faceUrl).toString().replace(/\/+$/, "");
  const url = new URL(base.endsWith("/mcp") ? base : `${base}/mcp`);
  const transport = new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${r.bearer}` }, redirect: "error" } });
  const client = new Client({ name: "systemiragian", version: VERSION });
  const transportError = (e: unknown): Error => {
    const code = (e as { code?: unknown } | null)?.code;
    if (code === 401) return new Refusal("tokenExpired", "Solidleaf rejected the credential; store the desk key again");
    if (code === 403) return new Refusal("entitlementDenied", "this key may not use the Solidleaf project");
    return new Error(`Solidleaf call failed: ${clean(e instanceof Error ? e.message : e, [r.bearer])}`);
  };
  try {
    await client.connect(transport);
  } catch (e) {
    throw transportError(e);
  }
  const call = async (name: "rev_status" | "stage_digest_proposal", args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    let reply;
    try {
      reply = await client.callTool({ name, arguments: args });
    } catch (e) {
      throw transportError(e);
    }
    const text = (reply.content as Array<{ text?: string }> | undefined)?.[0]?.text ?? "";
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new Error(`Solidleaf ${name}: unreadable reply`);
    }
    if (!reply.isError) return body;
    const code = String(body.code ?? "error");
    const elements = Array.isArray(body.conflictingElements) ? clean(body.conflictingElements.join(", "), [r.bearer]) : "";
    const what = `${elements ? `; conflicting elements: ${elements}` : ""}; nothing on the desk was changed`;
    if (code === "staleBase") throw new Refusal("staleDeskBase", `the Solidleaf desk moved past the base revision of this digest${what}`);
    if (code === "concurrentConflict") throw new Refusal("concurrentDeskConflict", `someone changed the same elements on the Solidleaf desk${what}`);
    if (code === "unauthorized" || code === "roleDenied") throw new Refusal("entitlementDenied", `Solidleaf refused ${name}: ${code}`);
    // INK-R97: an unmapped code is shown with the server's reason, both without credentials.
    const reason = typeof body.message === "string" ? clean(body.message, [r.bearer], 1000).trim() : "";
    throw new Error(`Solidleaf ${name} refused: ${clean(code, [r.bearer])}${reason ? `: ${reason}` : ""}`);
  };
  return {
    async baseRev(projectId) {
      const rev = (await call("rev_status", { projectId })).rev;
      if (typeof rev !== "string" || !rev) throw new Error("Solidleaf rev_status: no revision");
      return rev;
    },
    async stage(proposal, graph) {
      const body = await call("stage_digest_proposal", { ...proposal, nodes: graph.nodes, edges: graph.edges });
      if (typeof body.proposalId !== "string" || !body.proposalId) throw new Error("Solidleaf stage_digest_proposal: no proposal id");
      return { proposalId: body.proposalId };
    },
    close: () => client.close(),
  };
}
