/** INK-R50. The circuit graph: eight node labels and eleven edge types, named as in interfaces-inkmiragian.sysml. */
export const NODE_KINDS = ["SchDoc", "SchSheet", "SchPart", "SchGate", "SchPin", "SchNet", "SchSeg", "SchLabel"] as const;
export type NodeKind = (typeof NODE_KINDS)[number];

export const EDGE_KINDS = [
  "hasSheet", "sheetOf", "gateOf", "pinOf", "pinGate", "pinOnNet", "segOf", "segOnSheet", "segPin", "labelOf", "labelOnSheet",
] as const;
export type EdgeKind = (typeof EDGE_KINDS)[number];

/** The properties the importer writes on each label, besides key, src, gen and stale. No geometry (INK-R52). */
export const NODE_PROPS: Readonly<Record<NodeKind, readonly string[]>> = {
  SchDoc: ["name", "sourceSha256", "eagleVersion", "xrefLabel", "xrefPart"],
  SchSheet: ["number", "title"],
  SchPart: ["name", "value", "library", "deviceset", "device", "package", "technology", "supply"],
  SchGate: ["part", "gate", "sheet"],
  SchPin: ["part", "gate", "pin", "pad", "direction"],
  SchNet: ["name", "class", "sheets"],
  SchSeg: ["net", "sheet", "index"],
  SchLabel: ["net", "sheet", "xref"],
};

export interface Ref {
  label: NodeKind;
  key: string;
}

export interface GraphNode extends Ref {
  props: Record<string, string>;
}

export interface GraphEdge {
  type: EdgeKind;
  from: Ref;
  to: Ref;
}

export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}
