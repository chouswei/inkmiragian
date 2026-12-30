/**
 * INK-R79, INK-R81: the headless SolidCraft bridge. It starts `solidcraft-cli mcp --headless --in <file>` with an
 * argument array (no shell), speaks MCP over stdio, accepts only a tested CLI version and calls read commands only.
 * The one export (URDF, INK-R82) writes into a temporary directory that the caller allows and removes.
 */
import { access } from "node:fs/promises";
import { constants } from "node:fs";
import { delimiter, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Refusal } from "../errors.js";
import { VERSION } from "../version.js";
import type { TestedVersions } from "./versions.js";

/** How to start SolidCraft: the program and any arguments that go before `mcp`. Tests point it at a stub. */
export interface SolidCraftLaunch {
  command: string;
  args: readonly string[];
}

export interface SolidCraftSession {
  version: string;
  /** One `execute` call; the command's reply, already parsed. */
  execute(command: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}

const CALL_TIMEOUT_MS = 10 * 60_000;

/** Where the CLI normally is, per OS. Nothing here names a user or a machine. */
function standardPlaces(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  if (platform === "win32") {
    return [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Programs")].flatMap((d) => (d ? [join(d, "SolidCraft", "solidcraft-cli.exe")] : []));
  }
  const home = env.HOME;
  if (platform === "darwin") {
    return [
      "/Applications/SolidCraft.app/Contents/MacOS/solidcraft-cli",
      ...(home ? [join(home, "Applications/SolidCraft.app/Contents/MacOS/solidcraft-cli")] : []),
      "/usr/local/bin/solidcraft-cli",
      "/opt/homebrew/bin/solidcraft-cli",
    ];
  }
  return ["/usr/local/bin/solidcraft-cli", "/usr/bin/solidcraft-cli", "/opt/solidcraft/solidcraft-cli", ...(home ? [join(home, ".local/bin/solidcraft-cli")] : [])];
}

async function runnable(path: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    await access(path, platform === "win32" ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** SOLIDCRAFT_CLI, then PATH, then the standard install places (INK-R79). */
export async function findSolidCraft(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): Promise<SolidCraftLaunch> {
  const set = env.SOLIDCRAFT_CLI;
  const name = platform === "win32" ? "solidcraft-cli.exe" : "solidcraft-cli";
  const onPath = (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean).map((d) => join(d, name));
  for (const p of set ? [set] : [...onPath, ...standardPlaces(env, platform)]) {
    if (await runnable(p, platform)) return { command: p, args: [] };
  }
  throw new Refusal("solidcraftNotFound", set ? "SOLIDCRAFT_CLI does not name a runnable file" : "solidcraft-cli was not found; install SolidCraft or set SOLIDCRAFT_CLI to its path");
}

const oneLine = (s: string): string => s.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 300);
const failed = (what: string, e: unknown): Refusal => new Refusal("solidcraftFailed", `${what}: ${oneLine(e instanceof Error ? e.message : String(e))}`);

/**
 * Starts SolidCraft on `file` and refuses an untested version before any command runs (INK-R79). `writable` is the one
 * extra folder an export may write into (INK-R82).
 */
export async function openSolidCraft(launch: SolidCraftLaunch, file: string, tested: TestedVersions, writable?: string): Promise<SolidCraftSession> {
  const transport = new StdioClientTransport({
    command: launch.command,
    args: [...launch.args, "mcp", "--headless", "--in", file, ...(writable ? ["--allow-path", writable] : [])],
    env: getDefaultEnvironment(), // no token or key of this process reaches the child
    stderr: "ignore",
  });
  const client = new Client({ name: "systemiragian", version: VERSION });
  try {
    await client.connect(transport);
  } catch (e) {
    await client.close().catch(() => undefined);
    throw failed("SolidCraft did not start", e);
  }
  const version = client.getServerVersion()?.version ?? "";
  if (!tested.cliVersions.includes(version)) {
    await client.close().catch(() => undefined);
    throw new Refusal("unpinnedSolidcraft", `SolidCraft ${oneLine(version) || "(no version)"} is not a tested version (tested: ${tested.cliVersions.join(", ")})`);
  }
  return {
    version,
    async execute(command, params = {}) {
      let reply;
      try {
        reply = await client.callTool({ name: "execute", arguments: { command, params } }, undefined, { timeout: CALL_TIMEOUT_MS });
      } catch (e) {
        throw failed(`SolidCraft ${command} failed`, e);
      }
      const text = (reply.content as Array<{ type: string; text?: string }> | undefined)?.find((c) => c.type === "text")?.text ?? "";
      if (reply.isError) throw new Refusal("solidcraftFailed", `SolidCraft ${command} failed: ${oneLine(text)}`);
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch (e) {
        throw failed(`SolidCraft ${command} returned no JSON`, e);
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Refusal("solidcraftFailed", `SolidCraft ${command} returned no object`);
      return parsed as Record<string, unknown>;
    },
    close: () => client.close().catch(() => undefined),
  };
}
