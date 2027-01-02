#!/usr/bin/env node
// VER-134 (INK-R166): the Rust build names no MemNet gateway address or credential and needs no private network or VPN.
// Scans the Rust sources and dependency lists, the npm wrapper, and a built release binary:
//   node scripts/ver-134-scan.mjs <release-binary>
// The tests are not scanned: they plant the old names to show that nothing reads them.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** In sources and binary alike. */
const PATTERNS = [
  ["gateway environment name", /(systemiragian|memnet)_[a-z0-9_]*gateway|gateway_(url|token|credential|key|endpoint)/i],
  ["gateway setting", /gateway(url|token|endpoint)|memnethostallowlist|memnetendpoint|memnet gateway/i],
  ["private-network host name", /tailnet|tailscale|\.ts\.net\b|[a-z0-9-]\.(internal|lan|home\.arpa|corp)(?![a-z0-9_.-])(?=[:/"'])/i],
  // Carrier-grade NAT, RFC 1918 and the VPN's IPv6 prefix.
  ["private-network address", /(?<![\d.])(100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])|10\.\d{1,3}|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}(?![\d.])|fd7a:115c/i],
  ["VPN software", /wireguard|openvpn|boringtun|zerotier|netbird|nebula-vpn/i],
];
/** Also in sources only: too short to look for in a binary, whose symbol bytes can hold it by chance. */
const SOURCE_ONLY = [["VPN", /vpn/i]];

async function files(path) {
  const entries = await readdir(path, { withFileTypes: true });
  const found = await Promise.all(entries.map((e) => (e.isDirectory() ? files(join(path, e.name)) : [join(path, e.name)])));
  return found.flat();
}

const binary = process.argv[2];
if (!binary) {
  console.error("usage: node scripts/ver-134-scan.mjs <release-binary>");
  process.exit(2);
}
const sources = [
  ...(await files(join(ROOT, "rust", "src"))),
  ...["rust/Cargo.toml", "rust/Cargo.lock", "scripts/binary-wrapper.mjs"].map((f) => join(ROOT, f)),
];
const hits = [];
async function scan(path, patterns) {
  // One character per byte, so a binary scans like text.
  const text = (await readFile(path)).toString("latin1");
  for (const [what, pattern] of patterns) {
    const found = pattern.exec(text);
    if (found) hits.push(`${path}: ${what}: ${JSON.stringify(found[0])} at byte ${found.index}`);
  }
}
for (const path of sources) await scan(path, [...PATTERNS, ...SOURCE_ONLY]);
await scan(binary, PATTERNS);

for (const hit of hits) console.log(`VER-134 FAIL ${hit}`);
console.log(`VER-134: scanned ${sources.length} source files and 1 binary (${binary}): ${hits.length} hits`);
process.exit(hits.length ? 1 : 0);
