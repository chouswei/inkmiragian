/** INK-R101 to INK-R110: inputs, results and refusals of the desk working-graph view (InkmiragianModelViewInterfaces). */
import { Refusal, type RefusalCode } from "../errors.js";

export const VIEW_KINDS = ["overview", "neighbourhood", "traversal", "outline"] as const;
export type GraphViewKind = (typeof VIEW_KINDS)[number];
export const VIEW_FORMATS = ["html", "text", "json"] as const;
export type GraphViewFormat = (typeof VIEW_FORMATS)[number];
export const VIEW_SOURCES = ["desk", "memnet"] as const;
export type GraphViewSource = (typeof VIEW_SOURCES)[number];

/** INK-R109: a change that removes or renames a JSON field must change this. */
export const FORMAT_VERSION = "inkmiragian-graph-view/1";

/** The same input for `systemiragian view` and `graph_view` (INK-R101). No field holds a credential. */
export interface GraphViewInput {
  rootDirectory?: string;
  desk?: string;
  source?: string;
  memnetSession?: string;
  /** MemNet gateway for a tailnet host (INK-R108); default is the local serve. */
  memnetEndpoint?: string;
  viewKind?: string;
  fromNode?: string;
  depth?: number;
  nodeKinds?: string[];
  edgeKinds?: string[];
  outputFormat?: string;
  /** INK-R102 deskMoved: view the current desk revision although the stamp is older. */
  currentRevision?: boolean;
}

export interface ViewNode {
  nodeId: string;
  kind: string;
  label: string;
}
export interface ViewEdge {
  fromNode: string;
  toNode: string;
  kind: string;
}
export interface ViewGraph {
  nodes: ViewNode[];
  edges: ViewEdge[];
  truncated: boolean;
}

/** INK-R109: the JSON view format. Field names and their order are fixed. */
export interface GraphViewDocument {
  formatVersion: typeof FORMAT_VERSION;
  deskProject: string;
  deskRevision: string;
  stampRevision: string;
  source: GraphViewSource;
  viewKind: GraphViewKind;
  fromNode: string | null;
  depth: number | null;
  nodeKinds: string[];
  edgeKinds: string[];
  nodes: ViewNode[];
  edges: ViewEdge[];
  truncated: boolean;
  warnings: string[];
}

export interface GraphViewResult extends GraphViewDocument {
  /** The rendered html, text or json. */
  content: string;
}

/** INK-R105: a refusal of the view, with the message repeated as `detail` and the supported view kinds where they apply. */
export class GraphViewRefusal extends Refusal {
  constructor(
    code: RefusalCode,
    message: string,
    readonly supportedKinds: readonly GraphViewKind[] = [],
  ) {
    super(code, message);
  }
}
