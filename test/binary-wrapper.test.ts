import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { digestSchematic } from "schematic-digest";
import { tmp } from "./helpers.js";

/** VER-116 (INK-R34): the checksum gate of the npm wrapper; VER-115: the generated 200-sheet fixture. */
const load = (path: string): Promise<any> => import(new URL(path, import.meta.url).href);
const posix = { skip: process.platform === "win32" };

async function release(checksum: (digest: string) => string | undefined) {
  const dir = await tmp("wrapper-");
  const binary = join(dir, "systemiragian");
  const marker = join(dir, "ran");
  const script = `#!/bin/sh\necho ran > '${marker}'\nexit 7\n`;
  await writeFile(binary, script, { mode: 0o700 });
  const sums = join(dir, "SHA256SUMS");
  const text = checksum(createHash("sha256").update(script).digest("hex"));
  if (text !== undefined) await writeFile(sums, text);
  return { binary, marker, sums };
}

test("VER-116 INK-R34 a matching checksum runs the binary and passes its exit code on", posix, async () => {
  const { runVerified } = await load("../scripts/binary-wrapper.mjs");
  for (const format of [(d: string) => `${d}\n`, (d: string) => `${"0".repeat(64)}  other\n${d}  systemiragian\n`]) {
    const r = await release(format);
    assert.equal(await runVerified(r.binary, r.sums), 7);
    assert.equal(existsSync(r.marker), true);
    assert.equal(existsSync(r.binary), true);
  }
});

test("VER-116 INK-R34 a missing or different checksum deletes the binary and never runs it", posix, async () => {
  const { runVerified } = await load("../scripts/binary-wrapper.mjs");
  const cases: Array<[string, (d: string) => string | undefined]> = [
    ["checksumMissing", () => undefined],
    ["checksumMissing", () => ""],
    ["checksumMissing", (d) => `${d}  another-binary\n`],
    ["checksumMismatch", () => `${"0".repeat(64)}  systemiragian\n`],
  ];
  for (const [code, checksum] of cases) {
    const r = await release(checksum);
    await assert.rejects(runVerified(r.binary, r.sums), { code });
    assert.equal(existsSync(r.binary), false, code);
    assert.equal(existsSync(r.marker), false, code);
  }
});

test("VER-115 the generated large fixture is a 200-sheet schematic the Node reader accepts", async () => {
  const { repeatSchematic } = await load("../scripts/lib/schematic-fixture.mjs");
  const base = await readFile(fileURLToPath(new URL("fixtures/two-sheet.sch", import.meta.url)), "utf8");
  const big = repeatSchematic(base, 100);
  assert.equal(big.split("<sheet>").length - 1, 200);
  assert.equal(big.split("<part name=").length - 1, 600);
  const file = join(await tmp("sheets-"), "big.sch");
  await writeFile(file, big);
  const result = await digestSchematic({ file, doc: "demo" });
  assert.equal(result.dryRun, true);
});
