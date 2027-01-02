// INK-R34 (VER-116): the checksum gate of the thin npm wrapper. A downloaded release binary runs only when its sha256
// matches the published checksum; with a missing or different checksum the binary is deleted and never executed.
// This module downloads nothing, and the published package still runs the Node build.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { basename, resolve } from "node:path";

export class ChecksumError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** The sha256 for `name` in a `sha256sum` file, or the whole file when it holds one bare digest. */
export function expectedDigest(text, name) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 1 && /^[0-9a-fA-F]{64}$/.test(lines[0])) return lines[0].toLowerCase();
  for (const line of lines) {
    const m = /^([0-9a-fA-F]{64}) [ *](.+)$/.exec(line);
    if (m && m[2] === name) return m[1].toLowerCase();
  }
  return undefined;
}

export async function verifyBinary(binary, checksumFile) {
  const discard = async (code, message) => {
    await rm(binary, { force: true });
    throw new ChecksumError(code, message);
  };
  const text = await readFile(checksumFile, "utf8").catch(() => undefined);
  const want = text === undefined ? undefined : expectedDigest(text, basename(binary));
  if (!want) return discard("checksumMissing", `no sha256 checksum for ${basename(binary)}; the binary was deleted`);
  const got = createHash("sha256").update(await readFile(binary)).digest("hex");
  if (got !== want) return discard("checksumMismatch", `${basename(binary)} does not match its sha256 checksum; the binary was deleted`);
  return got;
}

/** Verifies, then runs the binary with the caller's arguments and returns its exit code. */
export async function runVerified(binary, checksumFile, args = [], options = { stdio: "inherit" }) {
  const path = resolve(binary);
  await verifyBinary(path, checksumFile);
  const result = spawnSync(path, args, options);
  if (result.error) throw result.error;
  return result.status ?? 1;
}
