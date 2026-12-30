#!/usr/bin/env node
// INK-R121, INK-R125: the final inkmiragian package. One notice on stderr, then systemiragian's own entry point runs in
// this process, so arguments, stdin, stdout and the exit code are its own.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

process.stderr.write("inkmiragian: this package is deprecated; install systemiragian instead (npm uninstall -g inkmiragian, then npm install -g systemiragian)\n");

const target = join(dirname(createRequire(import.meta.url).resolve("systemiragian/package.json")), "dist", "bin.js");
// The entry point reads its invoked name from argv[1]; pointing it at itself keeps the alias notice from printing twice.
process.argv[1] = target;
await import(pathToFileURL(target).href);
