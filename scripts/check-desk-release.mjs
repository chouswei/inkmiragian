#!/usr/bin/env node
// INK-R37. CI check: the stamp (sysml-models/.desk-rev) names the release the repo is meant to hold (SysMLEdge 0.13.0 release pull).
// No desk key, no token, no network, no dependency: plain Node. Run it with check-desk-stamp.mjs, which proves the files match the stamp.
// usage: node check-desk-release.mjs <Name@Letter> [--stamp path]
// Exit 0 the stamp has `release: <Name@Letter>`; 1 NO_STAMP / NO_RELEASE (stamp has none) / WRONG_RELEASE; 2 usage.
import { readFileSync } from "node:fs";

const RELEASE_RE = /^[A-Za-z_][A-Za-z0-9_]*(::[A-Za-z_][A-Za-z0-9_]*)*@[A-Z]$/;
const args = process.argv.slice(2);
let stampPath = "sysml-models/.desk-rev";
let want = "";
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--stamp") stampPath = args[++i] ?? "";
  else if (!want) want = args[i];
  else want = "";
}
if (!stampPath || !RELEASE_RE.test(want)) {
  console.error("usage: check-desk-release.mjs <Name@Letter> [--stamp path]");
  process.exit(2);
}
let text;
try {
  text = readFileSync(stampPath, "utf8");
} catch {
  console.error(`NO_STAMP: cannot read ${stampPath}. Run: systemiragian desk pull --release ${want}`);
  process.exit(1);
}
let rev = "";
let release = "";
for (const line of text.split(/\r?\n/)) {
  const m = /^(rev|release):\s*(\S+)\s*$/.exec(line);
  if (m?.[1] === "rev") rev = m[2];
  if (m?.[1] === "release") release = m[2];
}
if (!release) {
  console.error(`NO_RELEASE: ${stampPath} names no release (rev ${rev || "?"}). Run: systemiragian desk pull --release ${want}`);
  process.exit(1);
}
if (release !== want) {
  console.error(`WRONG_RELEASE: ${stampPath} names ${release}, expected ${want}. Run: systemiragian desk pull --release ${want}`);
  process.exit(1);
}
console.log(`ok: the desk stamp names release ${release} (rev ${rev})`);
