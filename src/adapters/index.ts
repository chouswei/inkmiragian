import type { ResolvedDesk } from "../account.js";
import type { DeskClient } from "../core.js";
import { Refusal } from "../errors.js";
import { connectDatumleaf, DATUMLEAF_READ_ONLY } from "./datumleaf.js";
import { connectSysmledge, SYSMLEDGE_READ_ONLY } from "./sysmledge.js";
import { connectCopperleaf, connectEndleaf } from "./stubs.js";

export type ConnectedDesk = DeskClient & { close(): Promise<void> };
export type Connect = (r: ResolvedDesk) => Promise<ConnectedDesk>;

/**
 * INK-R01, R23, R24: one core, one adapter per desk. SysMLEdge and Datumleaf (read only) are real; Endleaf and
 * Copperleaf are stubs. Solidleaf takes mechanism digest proposals only (INK-R84, adapters/solidleaf.ts).
 */
export const ADAPTERS = ["sysmledge", "endleaf", "copperleaf", "datumleaf", "solidleaf"] as const;

/** INK-R38: each adapter's read-only allowlist, known without a connection. The stubs relay nothing. */
export const READ_ONLY_BY_ADAPTER: Readonly<Record<string, readonly string[]>> = { sysmledge: SYSMLEDGE_READ_ONLY, endleaf: [], copperleaf: [], datumleaf: DATUMLEAF_READ_ONLY, solidleaf: [] };

/** Default connector: picks the adapter named by the desk link. */
export const connectByAdapter: Connect = async (r) => {
  switch (r.link.adapter) {
    case "sysmledge":
      return connectSysmledge(r);
    case "endleaf":
      return connectEndleaf(r);
    case "copperleaf":
      return connectCopperleaf(r);
    case "datumleaf":
      return connectDatumleaf(r);
    case "solidleaf":
      throw new Refusal("usage", "a Solidleaf desk takes only mechanism digest proposals (mechanism_digest with stageToSolidleaf)");
    default:
      throw new Refusal("noSuchDesk", `unknown adapter ${r.link.adapter}`);
  }
};
