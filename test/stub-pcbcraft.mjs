// INK-R87 to INK-R96 (VER-55 to VER-62): a stand-in for `pcbcraft-cli`. The JSON file named as the first argument is
// read at every start and every call. Every start and every `execute` command is logged to <config>.log.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [configPath, ...argv] = process.argv.slice(2);
const load = () => JSON.parse(readFileSync(configPath, "utf8"));
const log = (entry) => appendFileSync(`${configPath}.log`, JSON.stringify(entry) + "\n");
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
log({ argv });

const [verb] = argv;
if (verb === "--version") {
  process.stdout.write(`${load().version}\n`);
} else if (verb === "check") {
  const { check } = load();
  process.stdout.write(JSON.stringify(check.report));
  process.exitCode = check.exit;
} else if (verb === "snapshot" || verb === "export-step" || verb === "export") {
  const out = verb === "snapshot" ? argv[3] : verb === "export-step" ? argv[2] : argv[3];
  if ((load().failCli ?? []).includes(verb)) process.exitCode = 1;
  else writeFileSync(out, `stub ${verb}`);
} else if (verb === "mcp") {
  const calls = new Map();
  const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
  createInterface({ input: process.stdin }).on("line", (line) => {
    const message = JSON.parse(line);
    if (message.id === undefined) return;
    if (message.method === "initialize") {
      return send(message.id, { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "pcbcraft", version: "stub" } });
    }
    if (message.method !== "tools/call") return send(message.id, {});
    const { command, params } = message.params.arguments;
    log({ command, params });
    const config = load();
    // Lets a test change a project file in the middle of an export.
    if (config.touch?.command === command) appendFileSync(config.touch.file, " ");
    let reply = config.replies[command];
    if (Array.isArray(reply)) {
      const n = calls.get(command) ?? 0;
      calls.set(command, n + 1);
      reply = reply[Math.min(n, reply.length - 1)];
    }
    if (command.includes("render")) {
      if (!reply) return send(message.id, { content: [{ type: "image", data: PIXEL, mimeType: "image/png" }], isError: false });
    }
    const body = reply ?? { error: { code: "unknown_command" } };
    send(message.id, { content: [{ type: "text", text: JSON.stringify(body) }], isError: !!body.error });
  });
}
