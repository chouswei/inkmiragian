/**
 * INK-R12, INK-R24, INK-R94, INK-R95: the proposal-only adapter for circuit digests on Copperleaf. It reads the saved
 * baseline, reads the human Save state of a circuit proposal and stages proposals, with the user's own desk key, and
 * calls nothing else: it has no save, commit or merge operation. The generic Copperleaf adapter stays a stub.
 *
 * INK-R127 (VER-92): Copperleaf is reached over the public web by MCP over HTTPS to the URL the user configured (no
 * host is built in), with the user's own desk key as the Bearer credential. As INK-R22 says, plain http is allowed to
 * loopback only, and any other http URL refuses insecureUrl before a request is sent. The key is in no result or error:
 * every reply body and error text is redacted here, escaped and URL-encoded writings of the key included (redact.ts).
 *
 * Copperleaf has no published circuit interface yet, so the tool calls below are an assumption to confirm:
 * `rev_status {projectId}` → `{rev}`; `read_circuit_digest {projectId, docKey}` → `{currentRev, savedProposals?
 * (human-saved, oldest first), deskElements?, pendingProposals?}`; `read_circuit_proposal {projectId, proposalId}` → `{proposalId, humanSaved,
 * superseded, proposal}`; `stage_digest_proposal` (CopperleafCircuitProposal) → `{proposalId}` or `staleBase`.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ResolvedDesk } from "../account.js";
import type { CircuitFinding, CircuitSnapshots, CopperleafCircuitProposal, Snapshot } from "../circuit/types.js";
import { assertSafeUrl } from "../config.js";
import { Refusal, scrub } from "../errors.js";
import { redactText, redactValue } from "../redact.js";
import { VERSION } from "../version.js";

export interface PendingProposal {
  proposalId: string;
  proposal: CopperleafCircuitProposal;
}

export interface CircuitBaseline {
  currentRev: string;
  /** The snapshot of the last circuit digest a human saved, or null. */
  saved: CircuitSnapshots | null;
  savedFindings: CircuitFinding[];
  /** The saved desk circuit now, element by element, or null. */
  desk: Snapshot | null;
  pending: PendingProposal[];
}

export interface ProposalState {
  humanSaved: boolean;
  superseded: boolean;
  proposal: CopperleafCircuitProposal;
}

export interface CopperleafCircuitStage {
  read(projectId: string, docKey: string): Promise<CircuitBaseline>;
  proposal(projectId: string, proposalId: string): Promise<ProposalState | null>;
  /** Refuses staleDeskBase when the desk moved past `proposal.baseRev`. */
  stage(proposal: CopperleafCircuitProposal): Promise<{ proposalId: string }>;
  close(): Promise<void>;
}

/** One MCP tool call on the desk: its JSON body and whether it is an error. */
export type CopperleafCall = (name: CopperleafTool, args: Record<string, unknown>) => Promise<{ isError: boolean; body: Record<string, unknown> }>;
export const COPPERLEAF_TOOLS = ["rev_status", "read_circuit_digest", "read_circuit_proposal", "stage_digest_proposal"] as const;
export type CopperleafTool = (typeof COPPERLEAF_TOOLS)[number];

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export function circuitStage(call: CopperleafCall, close: () => Promise<void>, secrets: string[] = []): CopperleafCircuitStage {
  const ask = async (name: CopperleafTool, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const r = await call(name, args);
    // A reply that echoes the key must not carry it into a result, a proposal or MemNet (INK-R127, VER-92).
    const body = obj(redactValue(r.body, secrets));
    if (!r.isError) return body;
    const code = scrub(String(body["code"] ?? "error")).slice(0, 60);
    if (code === "staleBase") throw new Refusal("staleDeskBase", "the Copperleaf desk moved past the base revision of this digest; nothing on the desk was changed");
    if (code === "unauthorized" || code === "roleDenied") throw new Refusal("entitlementDenied", `Copperleaf refused ${name}: ${code}`);
    throw new Error(`Copperleaf ${name} refused: ${code}`);
  };
  const rev = async (projectId: string): Promise<string> => {
    const v = (await ask("rev_status", { projectId }))["rev"];
    if (typeof v !== "string" || !v) throw new Error("Copperleaf rev_status: no revision");
    return v;
  };
  return {
    async read(projectId, docKey) {
      const b = await ask("read_circuit_digest", { projectId, docKey });
      // Only a saved read-back proposal is a baseline; a saved forwardUpdate never replaces it (INK-R92).
      const saved = (Array.isArray(b["savedProposals"]) ? b["savedProposals"] : []).map(obj).filter((p) => p["proposalKind"] === "readBack" && p["docKey"] === docKey).at(-1);
      const snapshot = (v: unknown): Snapshot => {
        try {
          return obj(JSON.parse(String(v))) as Snapshot;
        } catch {
          throw new Error("Copperleaf read_circuit_digest: unreadable saved snapshot");
        }
      };
      return {
        currentRev: String(b["currentRev"] ?? "") || (await rev(projectId)),
        saved: saved ? { circuitSnapshot: snapshot(saved["circuitSnapshot"]), boardSnapshot: snapshot(saved["boardSnapshot"]), bomSnapshot: snapshot(saved["bomSnapshot"]) } : null,
        savedFindings: saved && Array.isArray(saved["findings"]) ? (saved["findings"] as CircuitFinding[]) : [],
        desk: b["deskElements"] ? (obj(b["deskElements"]) as Snapshot) : null,
        pending: (Array.isArray(b["pendingProposals"]) ? b["pendingProposals"] : []).map(obj).filter((p) => obj(p["proposal"])["docKey"] === docKey)
          .map((p) => ({ proposalId: String(p["proposalId"]), proposal: p["proposal"] as CopperleafCircuitProposal })),
      };
    },
    async proposal(projectId, proposalId) {
      const b = await ask("read_circuit_proposal", { projectId, proposalId });
      if (!b["proposal"] || b["proposalId"] !== proposalId) return null;
      return { humanSaved: b["humanSaved"] === true, superseded: b["superseded"] === true, proposal: b["proposal"] as CopperleafCircuitProposal };
    },
    async stage(proposal) {
      if ((await rev(proposal.projectId)) !== proposal.baseRev) throw new Refusal("staleDeskBase", "the Copperleaf desk moved past the base revision of this digest; nothing on the desk was changed");
      // The generated package is its own scope, so authored requirements and annotations outside it are left alone.
      const body = await ask("stage_digest_proposal", { ...proposal, generatedPackage: `circuitDigest/${proposal.docKey}` });
      if (typeof body["proposalId"] !== "string" || !body["proposalId"]) throw new Error("Copperleaf stage_digest_proposal: no proposal id");
      return { proposalId: body["proposalId"] };
    },
    close,
  };
}

export async function connectCopperleafCircuit(r: ResolvedDesk): Promise<CopperleafCircuitStage> {
  // Checked again here, not only at login: the stored link file can be edited (INK-R22, INK-R127).
  const base = assertSafeUrl(r.link.faceUrl).toString().replace(/\/+$/, "");
  const url = new URL(base.endsWith("/mcp") ? base : `${base}/mcp`);
  const transport = new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${r.bearer}` }, redirect: "error" } });
  const client = new Client({ name: "systemiragian", version: VERSION });
  const failed = (e: unknown): Error => {
    const code = (e as { code?: unknown } | null)?.code;
    if (code === 401) return new Refusal("tokenExpired", "Copperleaf rejected the credential; store the desk key again");
    if (code === 403) return new Refusal("entitlementDenied", "this key may not use the Copperleaf project");
    // A parse error quotes the start of the reply, which could be part of an echoed key that no scrub matches (VER-92).
    if (e instanceof SyntaxError) return new Error("Copperleaf call failed: unreadable reply");
    const message = e instanceof Error ? e.message : String(e);
    // fetch names the position and code of a key character that no HTTP header can carry (VER-92).
    if (e instanceof TypeError && message.includes("ByteString")) return new Error("Copperleaf call failed: the desk key cannot be sent in an HTTP header; store the desk key again");
    // Redacted before it is cut, so that no part of the key is left at the cut.
    return new Error(`Copperleaf call failed: ${scrub(redactText(message, [r.bearer])).slice(0, 200)}`);
  };
  try {
    await client.connect(transport);
  } catch (e) {
    throw failed(e);
  }
  const call: CopperleafCall = async (name, args) => {
    let reply;
    try {
      reply = await client.callTool({ name, arguments: args });
    } catch (e) {
      throw failed(e);
    }
    const raw = (reply.content as Array<{ text?: string }> | undefined)?.[0]?.text ?? "";
    // Parsed first: a replacement in the raw text misses escapes and can break the JSON. circuitStage redacts the body.
    try {
      return { isError: reply.isError === true, body: obj(JSON.parse(raw)) };
    } catch {
      throw new Error(`Copperleaf ${name}: unreadable reply`);
    }
  };
  const close = async (): Promise<void> => {
    try {
      await client.close();
    } catch (e) {
      throw failed(e);
    }
  };
  return circuitStage(call, close, [r.bearer]);
}
