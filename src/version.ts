import { readFileSync } from "node:fs";

/**
 * INK-R36: product code traces to a requirement id.
 * The package version, read from package.json at runtime so the MCP handshake (server and desk clients)
 * always reports the released version and cannot drift from package.json.
 * src/version.ts and dist/version.js both sit one level under the package root, where package.json is shipped.
 */
function readVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version?: unknown };
  if (typeof pkg.version !== "string" || !pkg.version) throw new Error("package.json has no version");
  return pkg.version;
}

export const VERSION: string = readVersion();
