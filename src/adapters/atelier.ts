import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { assertSafeUrl } from "../config.js";
import { AtelierError, Refusal, scrub } from "../errors.js";
import type { SecretStore } from "../store.js";
import { VERSION } from "../version.js";

/** INK-R46: where the Atelier face lives. */
export const ATELIER_FACE_URL = "https://atelier.inkmirage.xyz/mcp";

/** INK-R46: the only Atelier tools atelier view may call. Anything else refuses notReadOnly before a connection. */
export const ATELIER_READ_ONLY = ["changes", "read"] as const;

/** INK-R46, R16: the KeyStore entry holding the user's own Atelier key (stored with: auth login --with-token --desk atelier --adapter atelier). */
export const ATELIER_KEY_NAME = "desk:atelier";

/** INK-R46: the KeyStore entry holding a read-only UserTicket (stored with: auth login --with-token --desk atelier-ticket). */
export const ATELIER_TICKET_NAME = "desk:atelier-ticket";

/** The one session that is read with the key alone; Atelier refuses a ticket there. */
const SHARED_SESSION = "shared";

export interface AtelierReader {
  call(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}

export function assertAtelierReadOnly(tool: string): void {
  if (!(ATELIER_READ_ONLY as readonly string[]).includes(tool)) {
    throw new Refusal("notReadOnly", `"${tool}" is not a read tool; atelier view relays only ${ATELIER_READ_ONLY.join(", ")}`);
  }
}

/** INK-R46: a non-shared session cannot be read without a ticket, so nothing is sent. */
function noTicket(): AtelierError {
  return new AtelierError(
    "denied",
    "no read-only Atelier UserTicket for this session",
    "no_ticket",
    `store one with: systemiragian auth login --with-token --desk atelier-ticket --adapter atelier --face ${ATELIER_FACE_URL} (ticket on stdin), or pipe it to atelier view --ticket-stdin`,
  );
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * INK-R46, R68. Read-only Atelier MCP client over streamable HTTP. The Bearer key comes from the KeyStore, the UserTicket from
 * the KeyStore or the caller's stdin (never argv, URL or browser). notLoggedIn with no key; denied/no_ticket with no ticket for
 * a non-shared session. The allowlist is enforced per call, and neither credential appears in an error.
 */
export async function connectAtelier(store: SecretStore, o: { faceUrl?: string; ticket?: string; session?: string } = {}): Promise<AtelierReader> {
  const key = (await store.get(ATELIER_KEY_NAME))?.trim();
  if (!key) throw new Refusal("notLoggedIn", "no Atelier key stored; run: systemiragian auth login --with-token --desk atelier --adapter atelier --face " + ATELIER_FACE_URL);
  const ticket = (o.ticket ?? (await store.get(ATELIER_TICKET_NAME)))?.trim();
  if (o.session !== undefined && o.session !== SHARED_SESSION && !ticket) throw noTicket();
  const clean = (s: string): string => scrub(s, [key, ticket]);
  const url = new URL(assertSafeUrl(o.faceUrl ?? ATELIER_FACE_URL).toString());
  const client = new Client({ name: "systemiragian", version: VERSION });
  try {
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  } catch (e) {
    const code = (e as { code?: unknown })?.code;
    if (code === 401) throw new Refusal("tokenExpired", "Atelier rejected the stored key");
    throw new Error(clean(e instanceof Error ? e.message : "Atelier connect failed"));
  }
  return {
    async call(tool, args) {
      assertAtelierReadOnly(tool);
      const { ticket: _ticket, hostTicket: _hostTicket, ...rest } = args;
      const shared = rest.session === SHARED_SESSION;
      if (!shared && !ticket) throw noTicket();
      let r: { content?: Array<{ type: string; text?: string }>; isError?: boolean };
      try {
        r = (await client.callTool({ name: tool, arguments: shared ? rest : { ...rest, ticket } })) as typeof r;
      } catch (e) {
        throw new Error(clean(e instanceof Error ? e.message : `${tool} failed`));
      }
      const text = r.content?.[0]?.text ?? "";
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
      if (r.isError || (isObj(body) && body.ok === false)) {
        const e: Obj = isObj(body) ? (isObj(body.error) ? body.error : body) : {};
        const opt = (v: unknown): string | undefined => (typeof v === "string" ? clean(v) : undefined);
        if (typeof e.code === "string") {
          throw new AtelierError(clean(e.code), `${tool} refused: ${opt(e.message) ?? clean(e.code)}`, opt(e.reason), opt(e.nextAction));
        }
        throw new Error(`${tool} refused: ${clean(text).slice(0, 300)}`);
      }
      if (!isObj(body)) throw new Error(`${tool}: unreadable reply`);
      return body;
    },
    close: () => client.close(),
  };
}
