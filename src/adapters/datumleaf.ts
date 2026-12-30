import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ResolvedDesk } from "../account.js";
import { assertSafeUrl } from "../config.js";
import type { DeskClient } from "../core.js";
import { Refusal } from "../errors.js";
import { callJson, type Sleep } from "./sysmledge.js";
import { VERSION } from "../version.js";

/** INK-R39: where the public Datumleaf face lives. */
export const DATUMLEAF_FACE_URL = "https://datumleaf.inkmirage.xyz/mcp";

/** INK-R40: the 13 public read tools desk_call may relay to Datumleaf (the graph reads neighbors, traverse, path and guide included). prepare_write and submit_write are not on it. */
export const DATUMLEAF_READ_ONLY = ["resolve_part", "get_specs", "compare_parts", "search_by_spec", "cite", "list_parameters", "get_source", "explain_discrepancy", "get_history", "neighbors", "traverse", "path", "guide"] as const;

/** INK-R40 noSync: Datumleaf has no export and no stamp, so status, diff and pull refuse and write nothing. */
export function noSync(): Refusal {
  return new Refusal("emptyExport", "Datumleaf has no export and no stamp; desk_status, desk_diff and desk_pull do not apply to it. Nothing was written");
}

/**
 * INK-R39, R40. Datumleaf adapter: MCP over streamable HTTP to the public face. Read only: the allowlist is checked
 * before this connects, and the connection never carries an Authorization header or any credential.
 */
export async function connectDatumleaf(r: ResolvedDesk, o: { sleep?: Sleep } = {}): Promise<DeskClient & { close(): Promise<void> }> {
  const url = new URL(assertSafeUrl(r.link.faceUrl).toString());
  const client = new Client({ name: "systemiragian", version: VERSION });
  await client.connect(new StreamableHTTPClientTransport(url));
  return {
    id: "datumleaf",
    stampPath: "datumleaf/.desk-rev",
    appliedPath: (file) => `datumleaf/${file}`,
    readOnlyCalls: DATUMLEAF_READ_ONLY,
    status: async () => {
      throw noSync();
    },
    exportFile: async () => {
      throw noSync();
    },
    listFiles: async () => {
      throw noSync();
    },
    callTool: (name, args) => callJson(client, undefined, name, args, o.sleep),
    close: () => client.close(),
  };
}
