import { createHash } from "node:crypto";

/**
 * INK-R18. `sysml-models/.desk-rev` (ported from SysMLEdge SE-CLIENT-STAMP): `key: value` lines.
 *   projectId: <desk project id>
 *   rev: <desk rev the applied file was exported at>
 *   sha256: <64 hex, sha256 of the applied file's bytes>
 *   desk: sysmledge|endleaf|copperleaf      (optional)
 *   stampVersion: <int>                     (optional)
 * Unknown lines are ignored. A CI check compares sha256 with the file on disk; it needs no key.
 */
export interface DeskStamp {
  projectId: string;
  rev: string;
  sha256: string;
  desk?: string;
  stampVersion?: number;
}

export const STAMP_PATH = "sysml-models/.desk-rev";

export function sha256Hex(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

export function formatStamp(s: DeskStamp): string {
  return `projectId: ${s.projectId}\nrev: ${s.rev}\nsha256: ${s.sha256}\n${s.desk ? `desk: ${s.desk}\n` : ""}${s.stampVersion ? `stampVersion: ${s.stampVersion}\n` : ""}`;
}

/** The stamp, or null when the text is not a complete stamp. */
export function parseStamp(text: string): DeskStamp | null {
  const kv: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^(projectId|rev|sha256|desk|stampVersion):\s*(\S+)\s*$/.exec(line);
    if (m) kv[m[1]!] = m[2]!;
  }
  const { projectId, rev, sha256, desk, stampVersion } = kv;
  if (!projectId || !rev || !sha256 || !/^[0-9a-f]{64}$/.test(sha256)) return null;
  const out: DeskStamp = { projectId, rev, sha256 };
  if (desk) out.desk = desk;
  if (stampVersion && /^\d+$/.test(stampVersion)) out.stampVersion = Number(stampVersion);
  return out;
}
