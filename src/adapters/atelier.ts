import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { assertSafeUrl } from "../config.js";
import { Refusal, scrub } from "../errors.js";
import type { SecretStore } from "../store.js";
import { VERSION } from "../version.js";

/** INK-R46: where the Atelier face lives. */
export const ATELIER_FACE_URL = "https://atelier.inkmirage.xyz/mcp";

/** INK-R46: the only Atelier tools atelier view may call. Anything else refuses notReadOnly before a connection. */
export const ATELIER_READ_ONLY = ["search", "read", "traverse", "changes"] as const;

/** INK-R46, R16: the KeyStore entry holding the user's own Atelier key (stored with: auth login --with-token --desk atelier --adapter atelier). */
export const ATELIER_KEY_NAME = "desk:atelier";

export interface AtelierReader {
  call(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}

export function assertAtelierReadOnly(tool: string): void {
  if (!(ATELIER_READ_ONLY as readonly string[]).includes(tool)) {
    throw new Refusal("notReadOnly", `"${tool}" is not a read tool; atelier view relays only ${ATELIER_READ_ONLY.join(", ")}`);
  }
}

/**
 * INK-R46. Read-only Atelier MCP client over streamable HTTP. The Bearer key comes from the KeyStore only (never argv, URL or
 * browser). notLoggedIn when none is stored; the allowlist is enforced per call, and the key never appears in an error.
 */
export async function connectAtelier(store: SecretStore, o: { faceUrl?: string } = {}): Promise<AtelierReader> {
  const key = await store.get(ATELIER_KEY_NAME);
  if (!key) throw new Refusal("notLoggedIn", "no Atelier key stored; run: inkmiragian auth login --with-token --desk atelier --adapter atelier --face " + ATELIER_FACE_URL);
  const url = new URL(assertSafeUrl(o.faceUrl ?? ATELIER_FACE_URL).toString());
  const client = new Client({ name: "inkmiragian", version: VERSION });
  try {
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${key.trim()}` } } }));
  } catch (e) {
    const code = (e as { code?: unknown })?.code;
    if (code === 401) throw new Refusal("tokenExpired", "Atelier rejected the stored key");
    throw new Error(scrub(e instanceof Error ? e.message : "Atelier connect failed", [key]));
  }
  return {
    async call(tool, args) {
      assertAtelierReadOnly(tool);
      let r: { content?: Array<{ type: string; text?: string }>; isError?: boolean };
      try {
        r = (await client.callTool({ name: tool, arguments: args })) as typeof r;
      } catch (e) {
        throw new Error(scrub(e instanceof Error ? e.message : `${tool} failed`, [key]));
      }
      const text = r.content?.[0]?.text ?? "";
      if (r.isError) throw new Error(`${tool} refused: ${scrub(text, [key]).slice(0, 300)}`);
      try {
        return JSON.parse(text) as Record<string, unknown>;
      } catch {
        throw new Error(`${tool}: unreadable reply`);
      }
    },
    close: () => client.close(),
  };
}
