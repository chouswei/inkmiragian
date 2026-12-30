#!/usr/bin/env node
// INK-R113: the deprecated alias has its own entry point. When every bin points to the same file, npx runs the first one
// in the registry's sorted bin map instead of the one named after the package.
import { fileURLToPath } from "node:url";
import { LEGACY_NAME, NAME, noticeOnce } from "./rename.js";

noticeOnce("cli", `the command ${LEGACY_NAME} is deprecated; use ${NAME}`);
process.argv[1] = fileURLToPath(new URL("./bin.js", import.meta.url));
await import("./bin.js");
