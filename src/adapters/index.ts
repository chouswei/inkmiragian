import type { ResolvedDesk } from "../account.js";
import type { DeskClient } from "../core.js";
import { Refusal } from "../errors.js";
import { connectSysmledge } from "./sysmledge.js";
import { connectCopperleaf, connectEndleaf } from "./stubs.js";

export type ConnectedDesk = DeskClient & { close(): Promise<void> };
export type Connect = (r: ResolvedDesk) => Promise<ConnectedDesk>;

export const ADAPTERS = ["sysmledge", "endleaf", "copperleaf"] as const;

/** Default connector: picks the adapter named by the desk link. */
export const connectByAdapter: Connect = async (r) => {
  switch (r.link.adapter) {
    case "sysmledge":
      return connectSysmledge(r);
    case "endleaf":
      return connectEndleaf(r);
    case "copperleaf":
      return connectCopperleaf(r);
    default:
      throw new Refusal("noSuchDesk", `unknown adapter ${r.link.adapter}`);
  }
};
