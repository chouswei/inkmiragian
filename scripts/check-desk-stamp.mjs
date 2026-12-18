#!/usr/bin/env node
// INK-R10, INK-R19. CI check: the applied file's sha256 must equal the stamp (sysml-models/.desk-rev).
// No desk key, no token, no network, no dependency: plain Node. It proves the file equals the stamp, not that the
// stamp is the desk's latest rev (CI has no key); freshness comes from `inkmiragian desk status` on a customer machine.
// Ported from SysMLEdge scripts/check-desk-stamp.mjs (see NOTICE.md).
// usage: node check-desk-stamp.mjs <applied file, e.g. sysml-models/models/Root.sysml> [stamp path]
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const [file, stampPath = "sysml-models/.desk-rev"] = process.argv.slice(2);
if (!file) {
  console.error("usage: check-desk-stamp.mjs <applied file> [stamp]");
  process.exit(2);
}
let stampText;
let data;
try {
  stampText = readFileSync(stampPath, "utf8");
} catch {
  console.error(`NO_STAMP: cannot read ${stampPath}. Run: inkmiragian desk pull`);
  process.exit(1);
}
try {
  data = readFileSync(file);
} catch {
  console.error(`NO_FILE: cannot read ${file}`);
  process.exit(1);
}
const stamp = Object.fromEntries(
  stampText.split(/\r?\n/).map((l) => l.match(/^(\w+):\s*(\S+)\s*$/)).filter(Boolean).map((m) => [m[1], m[2]]),
);
if (!/^[0-9a-f]{64}$/.test(stamp.sha256 ?? "") || !stamp.rev || !stamp.projectId) {
  console.error(`NO_STAMP: ${stampPath} is not a complete stamp (projectId, rev, sha256)`);
  process.exit(1);
}
const actual = createHash("sha256").update(data).digest("hex");
if (actual !== stamp.sha256) {
  console.error(`DRIFT: ${file} sha256 ${actual} != stamp ${stamp.sha256} (rev ${stamp.rev}). Run: inkmiragian desk pull`);
  process.exit(1);
}
console.log(`ok: ${file} matches the desk stamp (rev ${stamp.rev})`);
