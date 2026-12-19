import { createHash } from "node:crypto";

/**
 * INK-R18. `sysml-models/.desk-rev` (ported from SysMLEdge SE-CLIENT-STAMP): `key: value` lines.
 *   projectId: <desk project id>
 *   rev: <desk rev the applied files were exported at>
 *   desk: sysmledge|endleaf|copperleaf      (optional)
 *   stampVersion: <int>                     (optional; 2 for the multi-file form)
 *   file: <repo path> <64 hex sha256>       (one line per applied file; repo path has no whitespace)
 *   release: <Name@Letter>                  (optional; only when the pull was of a release, SysMLEdge 0.13.0 SE-REL-TAG)
 * Legacy single-file form: a `sha256: <64 hex>` line instead of `file:` lines; it covers the one file you ask about.
 * Unknown lines are ignored. A CI check compares every listed sha256 with the file on disk; it needs no key.
 */
export interface StampFile {
  path: string;
  sha256: string;
}

export interface DeskStamp {
  projectId: string;
  rev: string;
  /** Legacy single-file hash (old stamps). Absent in multi-file stamps. */
  sha256?: string;
  /** Per applied file, in file order. Empty for a legacy stamp. */
  files: StampFile[];
  desk?: string;
  stampVersion?: number;
  /** The release this pull was of, written Name@Letter (for example Drone@C). Absent: not a release pull. */
  release?: string;
}

export const STAMP_PATH = "sysml-models/.desk-rev";
const HEX = /^[0-9a-f]{64}$/;
/** A release is a part def at one revision letter: Name@Letter, Name optionally qualified (Drone@C, Parts::Sensor@B). */
export const RELEASE_RE = /^[A-Za-z_][A-Za-z0-9_]*(::[A-Za-z_][A-Za-z0-9_]*)*@[A-Z]$/;
/** A desk rev or project id as written into a stamp, a branch name and a commit: no whitespace, slash or leading dash. */
export const DESK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export function sha256Hex(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

export function formatStamp(s: DeskStamp): string {
  const files = [...s.files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const f of files) {
    if (/\s/.test(f.path) || !HEX.test(f.sha256)) throw new Error(`cannot stamp ${JSON.stringify(f.path)}: path has whitespace or sha256 is not 64 hex`);
  }
  return (
    `projectId: ${s.projectId}\nrev: ${s.rev}\n` +
    (s.sha256 && files.length === 0 ? `sha256: ${s.sha256}\n` : "") +
    (s.desk ? `desk: ${s.desk}\n` : "") +
    (s.stampVersion ? `stampVersion: ${s.stampVersion}\n` : "") +
    (s.release ? `release: ${s.release}\n` : "") +
    files.map((f) => `file: ${f.path} ${f.sha256}\n`).join("")
  );
}

/** The stamp, or null when the text is not a complete stamp (needs projectId, rev and a legacy sha256 or at least one file). */
export function parseStamp(text: string): DeskStamp | null {
  const kv: Record<string, string> = {};
  const files: StampFile[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^(projectId|rev|sha256|desk|stampVersion|release):\s*(\S+)\s*$/.exec(line);
    if (m) kv[m[1]!] = m[2]!;
    const f = /^file:\s*(\S+)\s+([0-9a-f]{64})\s*$/.exec(line);
    if (f && !files.some((x) => x.path === f[1])) files.push({ path: f[1]!, sha256: f[2]! });
  }
  const { projectId, rev, sha256, desk, stampVersion, release } = kv;
  const legacy = !!sha256 && HEX.test(sha256);
  if (!projectId || !rev || (!legacy && files.length === 0)) return null;
  const out: DeskStamp = { projectId, rev, files };
  if (legacy && files.length === 0) out.sha256 = sha256!;
  if (desk) out.desk = desk;
  if (stampVersion && /^\d+$/.test(stampVersion)) out.stampVersion = Number(stampVersion);
  if (release && RELEASE_RE.test(release)) out.release = release;
  return out;
}

/** The sha256 the stamp records for one repo path; null when the stamp does not cover it. A legacy stamp covers whichever file is asked. */
export function stampShaFor(s: DeskStamp, path: string): string | null {
  if (s.files.length > 0) return s.files.find((f) => f.path === path)?.sha256 ?? null;
  return s.sha256 ?? null;
}
