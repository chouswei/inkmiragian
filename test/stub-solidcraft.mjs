// INK-R79, INK-R81 (VER-48 to VER-51): a stand-in for `solidcraft-cli mcp --headless --in <file>`: newline JSON-RPC
// over stdio. Its answers come from the JSON file named as the first argument, read at every start. It logs its
// argument vector and each command to <config>.log, so a test can see exactly what was asked of it.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createInterface } from "node:readline";

const configPath = process.argv[2];
const config = JSON.parse(readFileSync(configPath, "utf8"));
const log = (entry) => appendFileSync(`${configPath}.log`, JSON.stringify(entry) + "\n");
log({ argv: process.argv.slice(3) });
// Like the real CLI, an export is refused outside the folder named by --allow-path.
const allowAt = process.argv.indexOf("--allow-path");
const allowed = allowAt < 0 ? undefined : process.argv[allowAt + 1];

const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
const content = (value, isError = false) => ({ content: [{ type: "text", text: JSON.stringify(value) }], isError });

createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  if (message.method === "initialize") {
    return send(message.id, { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "solidcraft", version: config.version } });
  }
  if (message.method !== "tools/call") return send(message.id, {});
  const { command, params } = message.params.arguments;
  log({ command });
  if (command === "file.export" && typeof config.urdf === "string") {
    if (dirname(params.path) !== allowed) return send(message.id, content({ error: "outside the folders this agent may use" }, true));
    writeFileSync(params.path, config.urdf);
    return send(message.id, content({ path: params.path }));
  }
  const reply = config.replies[command];
  send(message.id, reply ? content(reply) : content({ error: `unknown command ${command}` }, true));
});
