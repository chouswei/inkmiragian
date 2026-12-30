/**
 * INK-R87, INK-R88, INK-R95, INK-R96: drives the user's local pcbcraft-cli. Every start is an argument list with no
 * shell. Reads use `mcp --read-only`; only the desk-gated update opens an editable session.
 */
import { execFile } from "node:child_process";
import { access, constants } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Refusal } from "../errors.js";
import { VERSION } from "../version.js";
import { TESTED_PCBCRAFT } from "./types.js";

const CALL_TIMEOUT_MS = 180_000;

/** How to start the CLI: the program and the arguments that come before PCBCraft's own. */
export interface Launch {
  command: string;
  args: string[];
}

export interface Reply {
  isError: boolean;
  /** The structured reply, or the JSON of the first text part. */
  body: Record<string, unknown>;
  /** The first image part, base64. */
  image?: string;
}

export interface PcbcraftSession {
  execute(command: string, params: Record<string, unknown>): Promise<Reply>;
  /** False once the process has ended (INK-R95: an ended session makes a preview stale). */
  alive(): boolean;
  close(): Promise<void>;
}

export interface CliRun {
  exitCode: number;
  stdout: string;
}

const executable = async (p: string): Promise<boolean> => access(p, constants.X_OK).then(() => true, () => false);

/** PCBCRAFT_CLI, then PATH, then the usual install places of each platform. Nothing is tied to one machine. */
export async function findPcbcraft(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): Promise<string | null> {
  const name = platform === "win32" ? "pcbcraft-cli.exe" : "pcbcraft-cli";
  if (env["PCBCRAFT_CLI"]) return (await executable(env["PCBCRAFT_CLI"])) ? env["PCBCRAFT_CLI"] : null;
  const home = env["HOME"] ?? env["USERPROFILE"] ?? homedir();
  const places =
    platform === "win32"
      ? [env["LOCALAPPDATA"], env["ProgramFiles"]].filter((d): d is string => !!d).map((d) => join(d, "PCBCraft"))
      : platform === "darwin"
        ? ["/Applications/PCBCraft.app/Contents/MacOS", join(home, "Applications/PCBCraft.app/Contents/MacOS"), "/usr/local/bin", "/opt/homebrew/bin"]
        : [join(home, ".local/bin"), "/usr/local/bin", "/opt/pcbcraft"];
  for (const dir of [...(env["PATH"] ?? env["Path"] ?? "").split(delimiter).filter(Boolean), ...places]) {
    const p = join(dir, name);
    if (await executable(p)) return p;
  }
  return null;
}

/** Runs one CLI subcommand and gives its exit code and output. */
export function runCli(launch: Launch, args: string[]): Promise<CliRun> {
  return new Promise((resolve) => {
    execFile(launch.command, [...launch.args, ...args], { timeout: CALL_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, shell: false }, (error, stdout) => {
      const code = error ? (typeof error.code === "number" ? error.code : -1) : 0;
      resolve({ exitCode: code, stdout: String(stdout) });
    });
  });
}

/** INK-R88: finds the CLI and checks its exact --version output before anything else runs. */
export async function testedLaunch(env: NodeJS.ProcessEnv, injected?: Launch): Promise<{ launch: Launch; version: string }> {
  let launch = injected;
  if (!launch) {
    const path = await findPcbcraft(env);
    if (!path) throw new Refusal("pcbcraftNotFound", `no pcbcraft-cli was found; install a tested PCBCraft version (${TESTED_PCBCRAFT.join(", ")}) from https://github.com/tangency-labs/pcbcraft, or point PCBCRAFT_CLI at it`);
    launch = { command: path, args: [] };
  }
  const r = await runCli(launch, ["--version"]);
  const version = r.stdout.trim();
  if (r.exitCode !== 0 || !(TESTED_PCBCRAFT as readonly string[]).includes(version)) {
    throw new Refusal("unpinnedPcbcraft", `the installed pcbcraft-cli is not a tested version; install ${TESTED_PCBCRAFT.join(", ")}`);
  }
  return { launch, version };
}

function parse(result: Record<string, unknown>): Reply {
  const content = Array.isArray(result["content"]) ? (result["content"] as Array<Record<string, unknown>>) : [];
  let body = result["structuredContent"] as Record<string, unknown> | undefined;
  if (!body) {
    const text = content.find((c) => c["type"] === "text")?.["text"];
    try {
      body = typeof text === "string" ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      body = {};
    }
  }
  const image = content.find((c) => c["type"] === "image")?.["data"];
  return { isError: result["isError"] === true, body, ...(typeof image === "string" ? { image } : {}) };
}

/** The PCBCraft error code of a failed call; its message may hold local paths and is not repeated (INK-R91). */
export function errorCodeOf(r: Reply): string {
  const e = r.body["error"] as { code?: unknown } | undefined;
  const code = String(e?.code ?? r.body["code"] ?? "error");
  return /^[a-z_]{1,48}$/.test(code) ? code : "error";
}

/** One headless `pcbcraft-cli mcp` process on the saved project. */
export async function openPcbcraft(launch: Launch, projectPath: string, o: { readOnly: boolean }): Promise<PcbcraftSession> {
  const transport = new StdioClientTransport({
    command: launch.command,
    args: [...launch.args, "mcp", ...(o.readOnly ? ["--read-only"] : []), "--project", projectPath],
    env: getDefaultEnvironment(),
    stderr: "ignore",
  });
  const client = new Client({ name: "systemiragian", version: VERSION });
  let open = true;
  client.onclose = () => {
    open = false;
  };
  try {
    await client.connect(transport);
  } catch {
    await client.close().catch(() => {});
    throw new Refusal("pcbcraftFailed", "pcbcraft-cli could not open the project");
  }
  return {
    async execute(command, params) {
      try {
        const r = await client.callTool({ name: "execute", arguments: { command, params, inspect: false } }, undefined, { timeout: CALL_TIMEOUT_MS });
        return parse(r as Record<string, unknown>);
      } catch {
        return { isError: true, body: { code: "call_failed" } };
      }
    },
    alive: () => open,
    async close() {
      open = false;
      await client.close().catch(() => {});
    },
  };
}
