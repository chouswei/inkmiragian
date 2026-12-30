/**
 * INK-R87, INK-R88, INK-R90, INK-R91: reads a native PCBCraft project (folder, project.json or packed .pc) as data.
 * It never writes, never follows a path out of the project, and hashes everything it reads.
 */
import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { inflateRawSync } from "node:zlib";
import { Refusal } from "../errors.js";
import { PROJECT_FORMAT_MAX, PROJECT_FORMAT_MIN, PROJECT_FORMATS_SKIPPED } from "./types.js";

const MAX_FILES = 5000;
const MAX_BYTES = 256 * 1024 * 1024;
const MAX_JSON = 32 * 1024 * 1024;
/** The folders that hold registered documents and project-owned assets. */
const OWNED_DIRS = ["sheets", "boards", "library", "assets"];

export interface NativeProject {
  /** What is handed to PCBCraft: the folder, or the .pc file. Never put into a result (INK-R91). */
  path: string;
  isArchive: boolean;
  sha256: string;
  id: string;
  name: string;
  format: string;
  /** component ID to authored fields of project.json. */
  components: Record<string, Record<string, unknown>>;
  sheets: Array<{ id: string; name: string }>;
  board: { id: string; document: Record<string, unknown> | null } | null;
}

export const sha256 = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");

const unsupported = (why: string): Refusal => new Refusal("unsupportedFormat", `${why}; circuit_digest reads a native PCBCraft project folder, its project.json or a packed .pc archive`);
const cannotOpen = (why: string): Refusal => new Refusal("pcbcraftFailed", `the project cannot be opened: ${why}`);

/** A relative name inside a project: no absolute path, drive letter, backslash or "..". */
export function safeName(name: string): boolean {
  if (!name || name.includes("\\") || name.includes("\0") || name.startsWith("/") || /^[A-Za-z]:/.test(name)) return false;
  return !name.split("/").includes("..");
}

function parseJson(data: Uint8Array, what: string): Record<string, unknown> {
  if (data.length > MAX_JSON) throw cannotOpen(`${what} is too large`);
  let v: unknown;
  try {
    v = JSON.parse(Buffer.from(data).toString("utf8"));
  } catch {
    throw cannotOpen(`${what} is not JSON`);
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw cannotOpen(`${what} is not a JSON object`);
  return v as Record<string, unknown>;
}

export function assertProjectFormat(format: unknown): string {
  const n = Number(/^pcbcraft-project\/(\d{1,6})$/.exec(String(format))?.[1] ?? NaN);
  if (Number.isNaN(n)) throw new Refusal("unknownFormatVersion", "the project names no PCBCraft project format");
  if (n < PROJECT_FORMAT_MIN) throw new Refusal("unknownFormatVersion", `project format pcbcraft-project/${n} is older than the tested ones; save the project with PCBCraft 0.4.0 and try again`);
  if (n > PROJECT_FORMAT_MAX || (PROJECT_FORMATS_SKIPPED as readonly number[]).includes(n)) {
    throw new Refusal("unknownFormatVersion", `project format pcbcraft-project/${n} is not on the tested list of this systemiragian release`);
  }
  return `pcbcraft-project/${n}`;
}

const inside = (root: string, p: string): boolean => {
  const r = relative(root, p);
  return r === "" || (!r.startsWith(`..${sep}`) && r !== ".." && !isAbsolute(r));
};

/** Every owned file of a project folder, as sorted relative names with "/" separators. Links out of the folder refuse. */
async function listOwned(root: string): Promise<string[]> {
  const real = await realpath(root);
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = async (rel: string): Promise<void> => {
    const abs = join(root, rel);
    const s = await lstat(abs);
    if (s.isSymbolicLink() && !inside(real, await realpath(abs))) throw unsupported("the project holds a link that leaves its folder");
    const t = s.isSymbolicLink() ? await stat(abs) : s;
    if (t.isDirectory()) {
      const key = await realpath(abs);
      if (seen.has(key)) return;
      seen.add(key);
      for (const e of (await readdir(abs)).sort()) if (!e.startsWith(".")) await visit(`${rel}/${e}`);
    } else if (t.isFile()) {
      out.push(rel);
      if (out.length > MAX_FILES) throw cannotOpen("the project holds too many files");
    }
  };
  await visit("project.json");
  for (const d of OWNED_DIRS) if (await lstat(join(root, d)).catch(() => null)) await visit(d);
  return out.sort();
}

interface ZipEntry {
  name: string;
  read(): Uint8Array;
}

/** The entries of a zip archive (stored or deflated), from its central directory. Unsafe names and links refuse. */
export function zipEntries(data: Buffer): Map<string, ZipEntry> {
  const bad = (): Refusal => cannotOpen("the .pc archive is damaged");
  let end = -1;
  for (let i = data.length - 22; i >= 0 && i >= data.length - 22 - 0xffff; i--) {
    if (data.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw bad();
  const count = data.readUInt16LE(end + 10);
  let at = data.readUInt32LE(end + 16);
  const out = new Map<string, ZipEntry>();
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > data.length || data.readUInt32LE(at) !== 0x02014b50) throw bad();
    const method = data.readUInt16LE(at + 10);
    const size = data.readUInt32LE(at + 20);
    const full = data.readUInt32LE(at + 24);
    const nameLength = data.readUInt16LE(at + 28);
    const mode = data.readUInt32LE(at + 38) >>> 16;
    const local = data.readUInt32LE(at + 42);
    const name = data.toString("utf8", at + 46, at + 46 + nameLength);
    at += 46 + nameLength + data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32);
    if (!safeName(name) || (mode & 0o170000) === 0o120000) throw unsupported("the .pc archive holds a path or link that leaves the project");
    total += full;
    if (total > MAX_BYTES) throw cannotOpen("the .pc archive is too large");
    out.set(name, {
      name,
      read: () => {
        if (local + 30 > data.length || data.readUInt32LE(local) !== 0x04034b50) throw bad();
        const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
        const raw = data.subarray(start, start + size);
        if (method === 0) return raw;
        if (method !== 8) throw bad();
        try {
          return inflateRawSync(raw, { maxOutputLength: MAX_JSON });
        } catch {
          throw bad();
        }
      },
    });
  }
  return out;
}

function describe(manifest: Record<string, unknown>): Pick<NativeProject, "id" | "name" | "format" | "components" | "sheets"> & { boards: Array<Record<string, unknown>> } {
  const format = assertProjectFormat(manifest["format"]);
  const id = String(manifest["id"] ?? "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) throw cannotOpen("project.json names no project UUID");
  const sheets = Array.isArray(manifest["sheets"]) ? (manifest["sheets"] as Array<Record<string, unknown>>) : [];
  for (const s of sheets) if (typeof s?.["file"] === "string" && !safeName(s["file"])) throw unsupported("a registered sheet leaves the project folder");
  const boards = Array.isArray(manifest["boards"]) ? (manifest["boards"] as Array<Record<string, unknown>>) : [];
  if (boards.length > 1) throw new Refusal("unsupportedFormat", "the project has more than one board; circuit_digest supports zero or one board");
  for (const b of boards) if (typeof b?.["folder"] === "string" && !safeName(b["folder"])) throw unsupported("a registered board leaves the project folder");
  const components: Record<string, Record<string, unknown>> = {};
  for (const c of Array.isArray(manifest["components"]) ? (manifest["components"] as Array<Record<string, unknown>>) : []) {
    components[`component-${String(c?.["id"])}`] = c;
  }
  return { id, name: String(manifest["name"] ?? ""), format, components, sheets: sheets.map((s) => ({ id: String(s?.["id"]), name: String(s?.["name"] ?? "") })), boards };
}

export async function readProject(filePath: string): Promise<NativeProject> {
  const given = resolve(filePath);
  const s = await stat(given).catch(() => null);
  if (!s) throw cannotOpen("no file or folder is at the given path");
  const archive = s.isFile() && given.toLowerCase().endsWith(".pc");
  if (s.isFile() && !archive && basename(given) !== "project.json") throw unsupported("this file is not a native PCBCraft project");

  if (archive) {
    if (s.size > MAX_BYTES) throw cannotOpen("the .pc archive is too large");
    const data = await readFile(given);
    const entries = zipEntries(data);
    const manifest = [...entries.keys()].filter((n) => n === "project.json" || n.endsWith("/project.json")).sort((a, b) => a.length - b.length)[0];
    if (!manifest) throw unsupported("the archive holds no project.json");
    const prefix = manifest.slice(0, -"project.json".length);
    const d = describe(parseJson(entries.get(manifest)!.read(), "project.json"));
    let board: NativeProject["board"] = null;
    const b = d.boards[0];
    if (b) {
      const doc = entries.get(`${prefix}boards/${String(b["folder"])}/board.json`);
      board = { id: String(b["id"]), document: doc ? parseJson(doc.read(), "board.json") : null };
    }
    return { path: given, isArchive: true, sha256: sha256(data), id: d.id, name: d.name, format: d.format, components: d.components, sheets: d.sheets, board };
  }

  const root = s.isDirectory() ? given : dirname(given);
  if (!(await stat(join(root, "project.json")).catch(() => null))) throw unsupported("the folder holds no project.json");
  const lines: string[] = [];
  const documents = new Map<string, Buffer>();
  let total = 0;
  for (const rel of await listOwned(root)) {
    total += (await stat(join(root, rel))).size;
    if (total > MAX_BYTES) throw cannotOpen("the project is too large");
    const data = await readFile(join(root, rel));
    lines.push(`${rel}\0${sha256(data)}\n`);
    if (rel === "project.json" || rel.endsWith("/board.json")) documents.set(rel, data);
  }
  const d = describe(parseJson(documents.get("project.json")!, "project.json"));
  let board: NativeProject["board"] = null;
  const b = d.boards[0];
  if (b) {
    const doc = documents.get(`boards/${String(b["folder"])}/board.json`);
    board = { id: String(b["id"]), document: doc ? parseJson(doc, "board.json") : null };
  }
  return { path: root, isArchive: false, sha256: sha256(lines.join("")), id: d.id, name: d.name, format: d.format, components: d.components, sheets: d.sheets, board };
}
