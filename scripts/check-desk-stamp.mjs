#!/usr/bin/env node
// INK-R10, INK-R19. CI check: every applied file the stamp (sysml-models/.desk-rev) lists must have the sha256 it records.
// No desk key, no token, no network, no dependency: plain Node. It proves the files equal the stamp, not that the
// stamp is the desk's latest rev (CI has no key); freshness comes from `systemiragian desk status` on a customer machine.
// Ported from SysMLEdge scripts/check-desk-stamp.mjs (see NOTICE.md).
// usage: node check-desk-stamp.mjs [--stamp path] [applied files...]
//   No file named: check every `file:` line of the stamp. Files named: check those (each must be listed).
//   Legacy single-file stamp (a `sha256:` line, no `file:` lines): name the one file it covers.
// Exit 0 ok; 1 NO_STAMP / NO_FILE / DRIFT; 2 usage.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
let stampPath = "sysml-models/.desk-rev";
const named = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--stamp") {
    stampPath = args[++i] ?? "";
    if (!stampPath) {
      console.error("usage: check-desk-stamp.mjs [--stamp path] [applied files...]");
      process.exit(2);
    }
  } else named.push(args[i]);
}
let stampText;
try {
  stampText = readFileSync(stampPath, "utf8");
} catch {
  console.error(`NO_STAMP: cannot read ${stampPath}. Run: systemiragian desk pull`);
  process.exit(1);
}
const kv = {};
const listed = new Map();
for (const line of stampText.split(/\r?\n/)) {
  const m = /^(projectId|rev|sha256):\s*(\S+)\s*$/.exec(line);
  if (m) kv[m[1]] = m[2];
  const f = /^file:\s*(\S+)\s+([0-9a-f]{64})\s*$/.exec(line);
  if (f && !listed.has(f[1])) listed.set(f[1], f[2]);
}
const legacy = /^[0-9a-f]{64}$/.test(kv.sha256 ?? "");
if (!kv.projectId || !kv.rev || (!legacy && listed.size === 0)) {
  console.error(`NO_STAMP: ${stampPath} is not a complete stamp (projectId, rev, and file lines or sha256)`);
  process.exit(1);
}
if (listed.size === 0 && named.length === 0) {
  console.error(`usage: ${stampPath} is a single-file stamp; name the applied file to check`);
  process.exit(2);
}
const paths = named.length > 0 ? named : [...listed.keys()];
let bad = 0;
for (const file of paths) {
  const want = listed.size > 0 ? listed.get(file) : kv.sha256;
  if (!want) {
    console.error(`DRIFT: ${file} is not listed in the stamp ${stampPath} (rev ${kv.rev})`);
    bad++;
    continue;
  }
  let data;
  try {
    data = readFileSync(file);
  } catch {
    console.error(`NO_FILE: cannot read ${file}`);
    bad++;
    continue;
  }
  const actual = createHash("sha256").update(data).digest("hex");
  if (actual !== want) {
    console.error(`DRIFT: ${file} sha256 ${actual} != stamp ${want} (rev ${kv.rev}). Run: systemiragian desk pull`);
    bad++;
  } else console.log(`ok: ${file} matches the desk stamp (rev ${kv.rev})`);
}
process.exit(bad > 0 ? 1 : 0);
