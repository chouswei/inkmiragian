#!/usr/bin/env node
// INK-R112, INK-R113: the one entry point of systemiragian and of its deprecated alias inkmiragian.
import { main } from "./cli.js";
import { announceAlias } from "./rename.js";

announceAlias(process.argv[1]);
const code = await main(process.argv.slice(2), {
  out: (l) => process.stdout.write(l + "\n"),
  err: (l) => process.stderr.write(l + "\n"),
  stdin: async () => {
    const chunks: Buffer[] = [];
    for await (const c of process.stdin) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString("utf8");
  },
});
// `mcp` returns while the stdio transport keeps the loop alive; every other command ends here.
if (process.argv[2] !== "mcp") process.exit(code);
