import { Refusal } from "../errors.js";
import type { EdgeKind, Graph, GraphEdge, GraphNode, NodeKind, Ref } from "./graph.js";
import { kid, kids, parseXml, path, type XmlElement } from "./xml.js";

/**
 * INK-R50, INK-R52, INK-R53. Reads an Eagle 6 or newer schematic into the circuit graph. Keys come from the
 * document key and the Eagle names. Positions, wires, junctions and symbol shapes are never read into the graph.
 * Content outside v1 is counted in the warnings, never dropped silently.
 */
export interface Schematic {
  graph: Graph;
  warnings: string[];
  eagleVersion: string;
}

interface Pin {
  name: string;
  direction: string;
}

interface Deviceset {
  gates: Map<string, string>; // gate name -> symbol name
  devices: Map<string, { package: string; pads: Map<string, string> }>;
}

interface Library {
  symbols: Map<string, { pins: Pin[]; frame: boolean }>;
  devicesets: Map<string, Deviceset>;
}

interface Part {
  name: string;
  lib: Library | undefined;
  set: Deviceset | undefined;
  device: string;
  supply: boolean;
}

/** Longest property value kept (MemNet caps a value at 32768 bytes). */
const MAX_VALUE = 4000;

const at = (el: XmlElement, k: string): string => el.attrs.get(k) ?? "";
const pair = (a: string, b: string): string => `${a}\u0000${b}`;

function readLibraries(schematic: XmlElement): Map<string, Library> {
  const out = new Map<string, Library>();
  for (const l of path(schematic, "libraries", "library")) {
    const lib: Library = { symbols: new Map(), devicesets: new Map() };
    for (const s of path(l, "symbols", "symbol")) {
      lib.symbols.set(at(s, "name"), {
        pins: kids(s, "pin").map((p) => ({ name: at(p, "name"), direction: at(p, "direction") || "io" })),
        frame: kids(s, "frame").length > 0,
      });
    }
    for (const d of path(l, "devicesets", "deviceset")) {
      const set: Deviceset = { gates: new Map(), devices: new Map() };
      for (const g of path(d, "gates", "gate")) set.gates.set(at(g, "name"), at(g, "symbol"));
      for (const dv of path(d, "devices", "device")) {
        const pads = new Map<string, string>();
        for (const c of path(dv, "connects", "connect")) pads.set(pair(at(c, "gate"), at(c, "pin")), at(c, "pad"));
        set.devices.set(at(dv, "name"), { package: at(dv, "package"), pads });
      }
      lib.devicesets.set(at(d, "name"), set);
    }
    out.set(pair(at(l, "name"), at(l, "urn")), lib);
  }
  return out;
}

export function parseSchematic(source: string, doc: string, docName: string): Schematic {
  const root = parseXml(source);
  if (root.name !== "eagle") throw new Refusal("notXml", "not an Eagle XML file");
  const eagleVersion = at(root, "version");
  const major = Number(/^(\d+)\./.exec(eagleVersion)?.[1] ?? NaN);
  if (!(major >= 6)) throw new Refusal("notXml", "schematic must be Eagle XML version 6 or newer");
  const schematic = kid(kid(root, "drawing"), "schematic");
  if (!schematic) throw new Refusal("notXml", "Eagle XML file holds no schematic");

  const skipped = new Map<string, number>();
  const warn = (what: string, n = 1): void => {
    if (n > 0) skipped.set(what, (skipped.get(what) ?? 0) + n);
  };

  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  const node = (label: NodeKind, key: string, props: Record<string, string>): Ref => {
    for (const [k, v] of Object.entries(props)) {
      if (v.length <= MAX_VALUE) continue;
      props[k] = v.slice(0, MAX_VALUE);
      warn("over-long values cut short");
    }
    if (nodes.has(pair(label, key))) warn("duplicate names (first one kept)");
    else nodes.set(pair(label, key), { label, key, props });
    return { label, key };
  };
  const edge = (type: EdgeKind, from: Ref, to: Ref): void => {
    edges.set(`${type}\u0000${from.key}\u0000${to.key}`, { type, from: { label: from.label, key: from.key }, to: { label: to.label, key: to.key } });
  };

  const docRef = node("SchDoc", doc, {
    name: docName,
    eagleVersion,
    xrefLabel: at(schematic, "xreflabel"),
    xrefPart: at(schematic, "xrefpart"),
  });

  const libraries = readLibraries(schematic);
  const libraryOf = (name: string, urn: string): Library | undefined => {
    const exact = libraries.get(pair(name, urn));
    if (exact) return exact;
    const named = [...libraries].filter(([k]) => k.startsWith(`${name}\u0000`));
    return named.length === 1 ? named[0]![1] : undefined;
  };

  const parts = new Map<string, Part>();
  const frameParts = new Set<string>();
  for (const p of path(schematic, "parts", "part")) {
    const name = at(p, "name");
    const lib = libraryOf(at(p, "library"), at(p, "library_urn"));
    const set = lib?.devicesets.get(at(p, "deviceset"));
    const symbols = [...(set?.gates.values() ?? [])].map((s) => lib!.symbols.get(s));
    warn("part attributes other than value", kids(p, "attribute").length);
    warn("part variants", kids(p, "variant").length);
    if (symbols.length > 0 && symbols.every((s) => s?.frame && s.pins.length === 0)) {
      frameParts.add(name);
      warn("frames");
      continue;
    }
    if (!set) warn("parts whose library device set is missing");
    const device = set?.devices.get(at(p, "device"));
    if (set && !device) warn("parts whose library device is missing");
    const supply = symbols.some((s) => s?.pins.some((pin) => pin.direction === "sup"));
    parts.set(name, { name, lib, set, device: at(p, "device"), supply });
    node("SchPart", `${doc}/part/${name}`, {
      name,
      value: at(p, "value"),
      library: at(p, "library"),
      deviceset: at(p, "deviceset"),
      device: at(p, "device"),
      package: device?.package ?? "",
      technology: at(p, "technology"),
      supply: supply ? "true" : "false",
    });
  }

  const classes = new Map(path(schematic, "classes", "class").map((c) => [at(c, "number"), at(c, "name")]));
  warn("net classes not imported as nodes (the class is kept on each net)", classes.size);
  warn("schematic attributes", path(schematic, "attributes", "attribute").length);
  warn("variant definitions", path(schematic, "variantdefs", "variantdef").length);
  warn("modules", path(schematic, "modules", "module").length);
  for (const t of path(schematic, "libraries", "library", "devicesets", "deviceset", "devices", "device", "technologies", "technology")) {
    warn("device attributes other than value", kids(t, "attribute").length);
  }

  const sheets = path(schematic, "sheets", "sheet");
  const pins = new Map<string, Ref>(); // part, gate, pin
  const sheetRefs: Ref[] = [];

  // All gates first: a net segment may name a pin of any gate on its sheet.
  sheets.forEach((sheet, i) => {
    const n = String(i + 1);
    const sheetRef = node("SchSheet", `${doc}/sheet/${n}`, { number: n, title: (kid(sheet, "description")?.text ?? "").trim() });
    sheetRefs.push(sheetRef);
    edge("hasSheet", docRef, sheetRef);
    warn("plain texts", path(sheet, "plain", "text").length);
    warn("frames", path(sheet, "plain", "frame").length);
    warn("module instances", path(sheet, "moduleinsts", "moduleinst").length);
    warn("buses", path(sheet, "busses", "bus").length);
    for (const inst of path(sheet, "instances", "instance")) {
      const partName = at(inst, "part");
      const gate = at(inst, "gate");
      if (frameParts.has(partName)) continue;
      // Smashed NAME and VALUE texts are attribute elements without a value of their own: placement only.
      warn("part attributes other than value", kids(inst, "attribute").filter((a) => a.attrs.has("value")).length);
      const part = parts.get(partName);
      if (!part) {
        warn("placed gates of unknown parts");
        continue;
      }
      const gateKey = `${doc}/gate/${partName}/${gate}`;
      if (nodes.has(pair("SchGate", gateKey))) {
        warn("gates placed twice (first one kept)");
        continue;
      }
      const gateRef = node("SchGate", gateKey, { part: partName, gate, sheet: n });
      edge("sheetOf", gateRef, sheetRef);
      edge("gateOf", gateRef, { label: "SchPart", key: `${doc}/part/${partName}` });
      const symbol = part.lib?.symbols.get(part.set?.gates.get(gate) ?? "");
      if (!symbol) {
        warn("placed gates whose symbol is missing (no pins)");
        continue;
      }
      const pads = part.set?.devices.get(part.device)?.pads;
      for (const pin of symbol.pins) {
        const pinRef = node("SchPin", `${doc}/pin/${partName}/${gate}/${pin.name}`, {
          part: partName,
          gate,
          pin: pin.name,
          pad: pads?.get(pair(gate, pin.name)) ?? "",
          direction: pin.direction,
        });
        pins.set(`${partName}\u0000${gate}\u0000${pin.name}`, pinRef);
        edge("pinOf", pinRef, { label: "SchPart", key: `${doc}/part/${partName}` });
        edge("pinGate", pinRef, gateRef);
      }
    }
  });

  const nets = new Map<string, { className: string; sheets: Set<number> }>();
  sheets.forEach((sheet, i) => {
    const n = i + 1;
    const sheetRef = sheetRefs[i]!;
    const segments = new Map<string, number>();
    for (const netEl of path(sheet, "nets", "net")) {
      const net = at(netEl, "name");
      const cls = at(netEl, "class");
      const entry = nets.get(net) ?? { className: classes.get(cls) ?? cls, sheets: new Set<number>() };
      nets.set(net, entry);
      entry.sheets.add(n);
      const netRef: Ref = { label: "SchNet", key: `${doc}/net/${net}` };
      for (const seg of kids(netEl, "segment")) {
        const index = (segments.get(net) ?? 0) + 1;
        segments.set(net, index);
        const segRef = node("SchSeg", `${doc}/seg/${net}/${n}/${index}`, { net, sheet: String(n), index: String(index) });
        edge("segOf", segRef, netRef);
        edge("segOnSheet", segRef, sheetRef);
        for (const ref of kids(seg, "pinref")) {
          if (frameParts.has(at(ref, "part"))) continue;
          const pinRef = pins.get(`${at(ref, "part")}\u0000${at(ref, "gate")}\u0000${at(ref, "pin")}`);
          if (!pinRef) {
            warn("pin references to unknown pins");
            continue;
          }
          edge("segPin", segRef, pinRef);
          edge("pinOnNet", pinRef, netRef);
        }
        kids(seg, "label").forEach((label, j) => {
          const labelRef = node("SchLabel", `${doc}/label/${net}/${n}/${index}/${j + 1}`, {
            net,
            sheet: String(n),
            xref: at(label, "xref") === "yes" ? "true" : "false",
          });
          edge("labelOf", labelRef, segRef);
          edge("labelOnSheet", labelRef, sheetRef);
        });
      }
    }
  });
  for (const [name, e] of nets) {
    node("SchNet", `${doc}/net/${name}`, { name, class: e.className, sheets: [...e.sheets].join(",") });
  }

  return {
    graph: { nodes: [...nodes.values()], edges: [...edges.values()] },
    warnings: [...skipped].map(([what, count]) => `${what}: ${count} (not imported)`),
    eagleVersion,
  };
}
