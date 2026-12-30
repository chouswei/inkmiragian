/**
 * INK-R86, INK-R88, INK-R89, INK-R93, INK-R94: the shapes and tested allowlists of circuit_digest. The allowlists
 * change only with a tested systemiragian release (INK-R88).
 */
export const CIRCUIT_OPERATIONS = ["digest", "readBack", "previewForwardUpdate", "applyForwardUpdate"] as const;
export type CircuitOperation = (typeof CIRCUIT_OPERATIONS)[number];

/** INK-R88 */
export const TESTED_PCBCRAFT = ["pcbcraft-cli 0.4.0"] as const;
export const PROJECT_FORMAT_MIN = 68;
export const PROJECT_FORMAT_MAX = 87;
export const PROJECT_FORMATS_SKIPPED = [77] as const;
export const SCHEMATIC_NETLIST_FORMAT = "pcbcraft-netlist/1";
export const BOARD_NETLIST_FORMAT = "pcbcraft-netlist/2";

export interface CircuitDigestInput {
  filePath: string;
  docKey: string;
  operation?: CircuitOperation | undefined;
  memnetEndpoint?: string | undefined;
  session?: string | undefined;
  dryRun?: boolean | undefined;
  prune?: boolean | undefined;
  includeStep?: boolean | undefined;
  stageToCopperleaf?: boolean | undefined;
  copperleafProject?: string | undefined;
  includeRenders?: boolean | undefined;
  forwardProposalId?: string | undefined;
  exportFabricationTo?: string | undefined;
}

export type CircuitFindingKind =
  | "unplacedComponent" | "orphanBoardDevice" | "deviceMismatch" | "unconnectedCopper" | "deskConflict" | "outOfSync"
  | "boardOnlyEdit" | "ercFinding" | "drcFinding" | "missingArtifact" | "checkUnavailable";

export interface CircuitFinding {
  findingKind: CircuitFindingKind;
  affectedKeys: string[];
  detail: string;
}

export interface CircuitDiffEntry {
  changeKind: "added" | "removed" | "changed";
  elementKey: string;
  beforeValue?: string;
  afterValue?: string;
}

/** Element key to canonical value text: the normalized form of a schematic, board or BOM snapshot (INK-R92). */
export type Snapshot = Record<string, string>;

export interface CircuitSnapshots {
  circuitSnapshot: Snapshot;
  boardSnapshot: Snapshot;
  bomSnapshot: Snapshot;
}

export interface ForwardUpdate {
  boardId: string;
  previewChanges: unknown;
  deferredChanges: number[];
}

export interface CopperleafCircuitProposal {
  proposalKind: "readBack" | "forwardUpdate";
  projectId: string;
  baseRev: string;
  docKey: string;
  sourceSha256: string;
  canonicalGraphHash: string;
  pcbcraftVersion: string;
  fileFormatVersion: string;
  circuitSnapshot: string;
  boardSnapshot: string;
  bomSnapshot: string;
  forwardUpdate?: ForwardUpdate;
  changes: CircuitDiffEntry[];
  findings: CircuitFinding[];
  renderSha256: string[];
  includedRenders: Array<{ name: string; sha256: string; base64: string }>;
  manufacturingAssessment: "notAssessed";
  humanSaveRequired: true;
}

export interface CircuitDigestResult {
  dryRun: boolean;
  sourceSha256: string;
  canonicalGraphHash: string;
  pcbcraftVersion: string;
  fileFormatVersion: string;
  noop: boolean;
  nodeCounts: string[];
  edgeCounts: string[];
  findings: CircuitFinding[];
  renderSha256: string[];
  stagedProposalId?: string;
  stagedBaseRev?: string;
  manufacturingAssessment: "notAssessed";
  /** INK-R95: PCBCraft's board_update_result after an apply. */
  boardUpdateResult?: unknown;
  /** INK-R95: why an apply did nothing and staged a new preview, or why file.save failed. */
  forwardUpdateNote?: string;
  /** INK-R96: file name of the fabrication zip; it needs human review. */
  fabricationExport?: { file: string; requiresHumanReview: true };
}
