import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import { Refusal } from "../errors.js";
import { parseSchematic } from "./eagle.js";
import { EDGE_KINDS, NODE_KINDS } from "./graph.js";
import { writeGraph, type WriteCounts } from "./memnet.js";

/** INK-R48, INK-R49. The one operation behind the schematic_digest tool and the CLI command. */
export const DEFAULT_PORT = 18765;
export const MAX_SCH_BYTES = 16 * 1024 * 1024;
export const DOC_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
export const SESSION_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

export interface DigestInput {
  file: string;
  doc: string;
  session?: string;
  dryRun?: boolean;
  prune?: boolean;
  port?: number;
}

export interface DigestResult extends WriteCounts {
  dryRun: boolean;
  sourceSha256: string;
  nodeCounts: string[];
  edgeCounts: string[];
  warnings: string[];
}

async function readSchematicFile(file: string): Promise<{ text: string; sha256: string }> {
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) throw new Refusal("usage", "the schematic file cannot be read");
  if (info.size > MAX_SCH_BYTES) throw new Refusal("notXml", `the schematic file is larger than ${MAX_SCH_BYTES} bytes`);
  const bytes = await readFile(file);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Refusal("notXml", "the schematic file is not UTF-8 XML");
  }
  return { text, sha256: createHash("sha256").update(bytes).digest("hex") };
}

const counts = (kinds: readonly string[], found: string[]): string[] => kinds.map((k) => `${k}=${found.filter((f) => f === k).length}`);

/** `host` is not a caller input: it exists so the loopback rule can be tested. */
export async function schematicDigest(input: DigestInput, host = "127.0.0.1"): Promise<DigestResult> {
  const dryRun = input.dryRun ?? true;
  const port = input.port ?? DEFAULT_PORT;
  if (!DOC_RE.test(input.doc)) throw new Refusal("usage", "doc is 1 to 64 characters of A-Z a-z 0-9 _ . - and starts with a letter or digit");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Refusal("usage", "port must be 1 to 65535");
  if (!dryRun && !input.session) throw new Refusal("sessionRequired", "writing needs a MemNet session opened with the circuit SCHEMA map; nothing was written");
  if (input.session !== undefined && !SESSION_RE.test(input.session)) throw new Refusal("usage", "session is not a valid MemNet session id");
  if (!dryRun && input.prune) throw new Refusal("usage", "prune is not available yet");

  const { text, sha256 } = await readSchematicFile(input.file);
  const sch = parseSchematic(text, input.doc, basename(input.file).replace(/\.sch$/i, ""));

  const written: WriteCounts = dryRun
    ? { noop: false, created: 0, updated: 0, unchanged: 0, stale: 0, pruned: 0 }
    : await writeGraph({ host, port, session: input.session! }, sch.graph, input.doc, sha256);
  return {
    dryRun,
    sourceSha256: sha256,
    nodeCounts: counts(NODE_KINDS, sch.graph.nodes.map((n) => n.label)),
    edgeCounts: counts(EDGE_KINDS, sch.graph.edges.map((e) => e.type)),
    warnings: sch.warnings,
    ...written,
  };
}
