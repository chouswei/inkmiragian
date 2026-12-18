import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import type { Operations } from "./app.js";
import { errorBody, scrub } from "./errors.js";

/**
 * INK-R02, R05 to R11, R17, R28. The stdio MCP server: exactly six tools and no listener. No tool takes or
 * returns a token or key; there is no login, propose or merge tool (INK-R12). Replies are compact JSON.
 */
export const TOOL_NAMES = ["desks_list", "desk_status", "desk_diff", "desk_pull", "stamp_verify", "desk_call"] as const;

const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

export function buildServer(ops: Operations): McpServer {
  const server = new McpServer({ name: "inkmiragian", version: "0.1.0" });
  const reply = (run: () => Promise<unknown>) => async () => {
    let secrets: string[] = [];
    try {
      secrets = await ops.heldSecrets();
      const body = await run();
      return { content: [{ type: "text" as const, text: scrub(JSON.stringify(body), secrets) }] };
    } catch (e) {
      return { isError: true, content: [{ type: "text" as const, text: JSON.stringify(errorBody(e, secrets)) }] };
    }
  };
  const desk = z.string().describe("linked desk name from desks_list");
  const file = z.string().describe("desk path of the file, e.g. models/Root.sysml");

  server.registerTool("desks_list", { description: "List linked desks: hostName, projectId, signedIn, entitled. Never returns a token or key.", inputSchema: {}, annotations: RO }, reply(() => ops.desksList()));
  server.registerTool("desk_status", { description: "Compare the repo's applied file with the desk: inSync, drifted, noFile or localEdit, with the desk rev and sha256 values.", inputSchema: { desk, file }, annotations: RO }, async (a: { desk: string; file: string }) => reply(() => ops.deskStatus(a.desk, a.file))());
  server.registerTool("desk_diff", { description: "Diff of the desk's current file against the repo's applied file. Writes nothing.", inputSchema: { desk, file }, annotations: RO }, async (a: { desk: string; file: string }) => reply(() => ops.deskDiff(a.desk, a.file))());
  server.registerTool(
    "desk_pull",
    {
      description: "Pull desk files into the repo: give file, files, or all=true. No-op when all are in sync, else one branch desk-pull/<rev>, write the changed applied files and the stamp, one commit, push and open a PR with your own git and gh. dryRun plans only. Never merges.",
      inputSchema: { desk, file: file.optional(), files: z.array(z.string()).optional(), all: z.boolean().optional(), dryRun: z.boolean().optional() },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (a: { desk: string; file?: string; files?: string[]; all?: boolean; dryRun?: boolean }) =>
      reply(() => ops.deskPull(a.desk, { ...(a.file ? { file: a.file } : {}), ...(a.files ? { files: a.files } : {}), ...(a.all ? { all: true } : {}), ...(a.dryRun ? { dryRun: true } : {}) }))(),
  );
  server.registerTool(
    "stamp_verify",
    { description: "Check the applied files' sha256 against the stamp (one file, several, or all it lists). Local only: no network, no token.", inputSchema: { file: z.string().optional().describe("repo path of one applied file; omit to check every file the stamp lists"), files: z.array(z.string()).optional(), stampPath: z.string().optional() }, annotations: { ...RO, openWorldHint: false } },
    async (a: { file?: string; files?: string[]; stampPath?: string }) => {
      const all = [...(a.file ? [a.file] : []), ...(a.files ?? [])];
      return reply(async () => ops.stampVerify(all.length > 0 ? all : undefined, a.stampPath))();
    },
  );
  server.registerTool(
    "desk_call",
    { description: "Relay one read-only call to a linked desk's own MCP tool (allowlist per desk). inkmiragian adds the credential; never put repo, git or key details in the arguments.", inputSchema: { desk, tool: z.string(), argsJson: z.string().optional().describe("JSON object of the tool arguments") }, annotations: RO },
    async (a: { desk: string; tool: string; argsJson?: string }) => reply(() => ops.deskCall(a.desk, a.tool, a.argsJson ?? "{}"))(),
  );
  return server;
}

/** Starts the stdio server (INK-R02). Opens no socket (INK-R32). */
export async function serveStdio(ops: Operations): Promise<void> {
  await buildServer(ops).connect(new StdioServerTransport());
}
