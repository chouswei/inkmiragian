import type { DeskClient } from "../core.js";
import { Refusal } from "../errors.js";
import type { ResolvedDesk } from "../account.js";

/**
 * INK-R24. Interface stubs only; they refuse with adapterStub and write nothing (INK-R31). Copperleaf is
 * define-only (no code, no client yet). Endleaf's artifact (which file goes in the customer repo) is an open
 * owner question, and no export tool exists yet.
 */
function stub(id: "endleaf" | "copperleaf"): DeskClient & { close(): Promise<void> } {
  const nope = (): never => {
    throw new Refusal("adapterStub", `the ${id} adapter is an interface stub in v1`);
  };
  return {
    id,
    stampPath: `${id}/.desk-rev`,
    appliedPath: (file) => `${id}/${file}`,
    readOnlyCalls: [],
    status: async () => nope(),
    exportFile: async () => nope(),
    listFiles: async () => nope(),
    callTool: async () => nope(),
    close: async () => {},
  };
}

export const connectEndleaf = async (_r: ResolvedDesk) => stub("endleaf");
export const connectCopperleaf = async (_r: ResolvedDesk) => stub("copperleaf");
