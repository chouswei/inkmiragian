import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { DOC_RE, SESSION_RE, type DigestInput } from "schematic-digest";
import { z } from "zod";
import type { Operations } from "./app.js";
import { DOC_KEY_RE as CIRCUIT_DOC_RE, SESSION_KEY_RE as CIRCUIT_SESSION_RE } from "./circuit/digest.js";
import { CIRCUIT_OPERATIONS, type CircuitDigestInput } from "./circuit/types.js";
import { errorBody, scrub } from "./errors.js";
import { INPUT_LIMIT, SENTENCE_LIMIT } from "./feedback.js";
import type { GraphViewInput } from "./graph-view/types.js";
import { DOC_KEY_RE, SESSION_KEY_RE, type MechanismDigestInput } from "./mechanism/digest.js";
import { RELEASE_RE } from "./stamp.js";
import { VERSION } from "./version.js";

/**
 * INK-R02, R05 to R11, R17, R28, R38, R48, R78, R86, R101, R128. The stdio MCP server: exactly eleven tools and no listener. No tool
 * takes or returns a token or key; there is no login, save, commit or merge tool, and the only online desk writes are
 * the proposals mechanism_digest stages on Solidleaf and circuit_digest stages on Copperleaf (INK-R12, INK-R85,
 * INK-R94). Replies are compact JSON, except the one text line of report_feedback.
 * Each tool has its own strict input schema (INK-R38): unknown fields are refused, every string and list has a bound.
 */
export const TOOL_NAMES = ["desks_list", "desk_status", "desk_diff", "desk_pull", "stamp_verify", "desk_call", "schematic_digest", "mechanism_digest", "circuit_digest", "graph_view", "report_feedback"] as const;

const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

/** Bounds of the tool inputs (INK-R38). */
export const LIMITS = { path: 256, files: 200, title: 200, argsJson: 65536, file: 1024, url: 2048, project: 128 } as const;

const deskName = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/, "desk names use 1-32 chars of a-z 0-9 _ -").describe("linked desk name from desks_list");
const deskFile = z.string().min(1).max(LIMITS.path).describe("desk path of the file, e.g. models/Root.sysml");
const repoPath = z.string().min(1).max(LIMITS.path);

/** One strict input schema per tool. Exported so a test can pin them. */
export const INPUT_SCHEMAS = {
  desks_list: z.object({}).strict(),
  desk_status: z.object({ desk: deskName, file: deskFile }).strict(),
  desk_diff: z.object({ desk: deskName, file: deskFile }).strict(),
  desk_pull: z
    .object({
      desk: deskName,
      file: deskFile.optional(),
      files: z.array(deskFile).max(LIMITS.files).optional(),
      all: z.boolean().optional().describe("every file the desk exports, except proposals/"),
      title: z.string().min(1).max(LIMITS.title).optional().describe("PR title; default names the files or the release and the desk rev"),
      release: z.string().max(80).regex(RELEASE_RE, "a release is written Name@Letter, e.g. Drone@C").optional().describe("pull a release: the stamp names it"),
      dryRun: z.boolean().optional(),
    })
    .strict(),
  stamp_verify: z
    .object({
      file: repoPath.optional().describe("repo path of one applied file; omit to check every file the stamp lists"),
      files: z.array(repoPath).max(LIMITS.files).optional(),
      stampPath: repoPath.optional(),
    })
    .strict(),
  desk_call: z
    .object({
      desk: deskName,
      tool: z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/, "tool name is not valid"),
      argsJson: z.string().max(LIMITS.argsJson).optional().describe("JSON object of the tool arguments"),
    })
    .strict(),
  schematic_digest: z
    .object({
      file: z.string().min(1).max(LIMITS.file).describe("local path of an Eagle 6+ / Fusion .sch XML file"),
      doc: z.string().regex(DOC_RE, "doc uses 1-64 chars of A-Z a-z 0-9 _ . -").describe("document name; prefixes every node of this schematic"),
      session: z.string().regex(SESSION_RE, "session is not a valid MemNet session id").optional().describe("MemNet session to write into; default is the session schematic-digest keeps for this doc"),
      dryRun: z.boolean().optional().describe("default true: parse and count only, no connection"),
      prune: z.boolean().optional().describe("delete this document's stale items"),
      port: z.number().int().min(1).max(65535).optional().describe("local memnet serve port on 127.0.0.1, default 18765"),
    })
    .strict(),
  mechanism_digest: z
    .object({
      filePath: z.string().min(1).max(LIMITS.file).describe("local path of a SolidCraft .sc file"),
      docKey: z.string().regex(DOC_KEY_RE, "docKey uses 1-64 chars of A-Z a-z 0-9 _ . -").describe("document name; prefixes every node of this mechanism"),
      sessionKey: z.string().regex(SESSION_KEY_RE, "sessionKey is not a valid MemNet session id").optional().describe("MemNet session to write into; default is the session kept for this document"),
      memnetEndpoint: z.string().min(1).max(LIMITS.url).optional().describe("MemNet gateway URL: http on loopback or https on a tailnet host; default is the local memnet serve on 127.0.0.1:18765"),
      dryRun: z.boolean().optional().describe("default true: read and count only, no MemNet or desk connection"),
      prune: z.boolean().optional().describe("default false: delete this document's stale items"),
      crossCheckUrdf: z.boolean().optional().describe("also compare with a temporary URDF export; warnings only"),
      stageToSolidleaf: z.boolean().optional().describe("also stage the graph as a proposal on your Solidleaf desk; never saved"),
      solidleafProject: z.string().min(1).max(LIMITS.project).optional().describe("Solidleaf project id for the proposal"),
    })
    .strict(),
  circuit_digest: z
    .object({
      filePath: z.string().min(1).max(LIMITS.file).describe("local path of a native PCBCraft project folder, its project.json or a .pc archive"),
      docKey: z.string().regex(CIRCUIT_DOC_RE, "docKey uses 1-64 chars of A-Z a-z 0-9 _ . -").describe("document name; prefixes every node of this circuit"),
      operation: z.enum(CIRCUIT_OPERATIONS).optional().describe("default digest"),
      session: z.string().regex(CIRCUIT_SESSION_RE, "session is not a valid MemNet session id").optional().describe("MemNet session to write into; default is the session kept for this document"),
      memnetEndpoint: z.string().min(1).max(LIMITS.url).optional().describe("MemNet gateway URL: http on loopback or https on a tailnet host; default is the local memnet serve on 127.0.0.1:18765"),
      dryRun: z.boolean().optional().describe("default true: local read and count only, no MemNet or desk connection, no project change"),
      prune: z.boolean().optional().describe("default false: delete this document's stale items"),
      includeStep: z.boolean().optional().describe("also export a STEP model of the board"),
      includeRenders: z.boolean().optional().describe("also make a 3D picture of the board and send render files with a proposal"),
      stageToCopperleaf: z.boolean().optional().describe("with digest, also stage the difference as a proposal on your Copperleaf desk; never saved"),
      copperleafProject: z.string().min(1).max(LIMITS.project).optional().describe("Copperleaf project id for proposals"),
      forwardProposalId: z.string().min(1).max(LIMITS.project).optional().describe("applyForwardUpdate: the forwardUpdate proposal a human saved"),
      exportFabricationTo: z.string().min(1).max(LIMITS.file).optional().describe("new local directory for fabrication files; they need human review and are never uploaded"),
    })
    .strict(),
  // INK-R101: the same input as `systemiragian view`. View, source and format are strings so the engine refuses a wrong one with its own code.
  graph_view: z
    .object({
      rootDirectory: z.string().min(1).max(LIMITS.file).optional().describe("repo directory holding sysml-models/.desk-rev; default the working directory"),
      desk: deskName.optional().describe("linked SysMLEdge desk; default the one of the stamp's project"),
      source: z.string().max(16).optional().describe("desk (default) or memnet"),
      memnetSession: z.string().regex(SESSION_KEY_RE, "memnetSession is not a valid MemNet session id").optional().describe("MemNet session that holds the desk graph (source memnet)"),
      memnetEndpoint: z.string().min(1).max(LIMITS.url).optional().describe("MemNet gateway URL: http on loopback or https on a tailnet host; default the local memnet serve"),
      viewKind: z.string().max(32).optional().describe("overview, neighbourhood, traversal or outline; default overview, or neighbourhood when fromNode is given"),
      fromNode: z.string().min(1).max(1024).optional().describe("qualified name of the chosen node (neighbourhood, traversal)"),
      depth: z.number().int().min(1).max(1000).optional().describe("default 1"),
      nodeKinds: z.array(z.string().min(1).max(64)).max(32).optional(),
      edgeKinds: z.array(z.string().min(1).max(64)).max(32).optional(),
      outputFormat: z.string().max(16).optional().describe("html (default), text or json"),
      currentRevision: z.boolean().optional().describe("view the graph although its desk revision differs from the stamp"),
    })
    .strict(),
  // INK-R128: sentence is the only field. No max of 280 here: longer text is cut, not refused.
  report_feedback: z
    .object({
      sentence: z
        .string({ required_error: "sentence is required; nothing was sent" })
        .max(INPUT_LIMIT)
        .describe(`one non-empty sentence of feedback, at most ${SENTENCE_LIMIT} characters; longer text is cut to ${SENTENCE_LIMIT}`),
    })
    .strict(),
} as const;

export function buildServer(ops: Operations): McpServer {
  const server = new McpServer({ name: "systemiragian", version: VERSION });
  const reply = (run: () => Promise<unknown>, more: string[] = []) => async () => {
    let secrets: string[] = more;
    try {
      secrets = [...(await ops.heldSecrets()), ...more];
      const body = await run();
      return { content: [{ type: "text" as const, text: scrub(JSON.stringify(body), secrets) }] };
    } catch (e) {
      return { isError: true, content: [{ type: "text" as const, text: JSON.stringify(errorBody(e, secrets)) }] };
    }
  };

  server.registerTool("desks_list", { description: "List linked desks: hostName, projectId, signedIn, entitled. Never returns a token or key.", inputSchema: INPUT_SCHEMAS.desks_list, annotations: RO }, reply(() => ops.desksList()));
  server.registerTool(
    "desk_status",
    { description: "Compare the repo's applied file with the desk: inSync, drifted, noFile or localEdit, with the desk rev and sha256 values.", inputSchema: INPUT_SCHEMAS.desk_status, annotations: RO },
    async (a: { desk: string; file: string }) => reply(() => ops.deskStatus(a.desk, a.file))(),
  );
  server.registerTool(
    "desk_diff",
    { description: "Diff of the desk's current file against the repo's applied file. Writes nothing.", inputSchema: INPUT_SCHEMAS.desk_diff, annotations: RO },
    async (a: { desk: string; file: string }) => reply(() => ops.deskDiff(a.desk, a.file))(),
  );
  server.registerTool(
    "desk_pull",
    {
      description:
        "Pull desk files into the repo: give file, files, or all=true (never proposals/). No-op when all are in sync, else one branch desk-pull/<rev>, write the changed applied files and the stamp (and the desk sharing ticket file when the export carries one), one commit, push and open a PR with your own git and gh. title sets the PR title; release=Name@Letter pulls a release and names it in the stamp. dryRun plans only. Never merges.",
      inputSchema: INPUT_SCHEMAS.desk_pull,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (a: { desk: string; file?: string; files?: string[]; all?: boolean; title?: string; release?: string; dryRun?: boolean }) =>
      reply(() =>
        ops.deskPull(a.desk, {
          ...(a.file ? { file: a.file } : {}),
          ...(a.files ? { files: a.files } : {}),
          ...(a.all ? { all: true } : {}),
          ...(a.title !== undefined ? { title: a.title } : {}),
          ...(a.release !== undefined ? { release: a.release } : {}),
          ...(a.dryRun ? { dryRun: true } : {}),
        }),
      )(),
  );
  server.registerTool(
    "stamp_verify",
    { description: "Check the applied files' sha256 against the stamp (one file, several, or all it lists). Local only: no network, no token.", inputSchema: INPUT_SCHEMAS.stamp_verify, annotations: { ...RO, openWorldHint: false } },
    async (a: { file?: string; files?: string[]; stampPath?: string }) => {
      const all = [...(a.file ? [a.file] : []), ...(a.files ?? [])];
      return reply(async () => ops.stampVerify(all.length > 0 ? all : undefined, a.stampPath))();
    },
  );
  server.registerTool(
    "desk_call",
    { description: "Relay one read-only call to a linked desk's own MCP tool (allowlist per desk, checked before any connection). systemiragian adds the desk credential, except for Datumleaf, which is public and gets none; never put repo, git or key details in the arguments.", inputSchema: INPUT_SCHEMAS.desk_call, annotations: RO },
    async (a: { desk: string; tool: string; argsJson?: string }) => reply(() => ops.deskCall(a.desk, a.tool, a.argsJson ?? "{}"))(),
  );
  server.registerTool(
    "schematic_digest",
    {
      description:
        "Read a local Eagle 6+ / Fusion schematic (.sch) into a MemNet circuit graph: nets, pins, parts and sheet membership, no geometry. dryRun (default true) returns counts, warnings and the file sha256 without connecting. With dryRun false it writes to the local memnet serve on 127.0.0.1 that schematic-digest memnet up started, reusing the session kept for this doc or opening one; it never closes a session.",
      inputSchema: INPUT_SCHEMAS.schematic_digest,
      // Annotations are fixed per tool, so it is marked mutating; only dryRun false writes (INK-R28).
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (a: DigestInput) => reply(() => ops.schematicDigest(a), a.session ? [a.session] : [])(),
  );
  server.registerTool(
    "mechanism_digest",
    {
      description:
        "Read a local SolidCraft mechanism through headless solidcraft-cli (tested versions only) into a CAD-independent MemNet graph: parts, occurrences, joints with solved axes and limits, DoF, mass properties, user parameters and BOM data, no geometry. dryRun (default true) returns counts, hashes and warnings without connecting to MemNet or a desk. With dryRun false it writes to the local memnet serve or to your MemNet gateway, and with stageToSolidleaf it stages a proposal on your Solidleaf desk; it never saves, commits or merges there.",
      inputSchema: INPUT_SCHEMAS.mechanism_digest,
      // Annotations are fixed per tool, so it is marked mutating; only dryRun false writes (INK-R28).
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    async (a: MechanismDigestInput) => reply(() => ops.mechanismDigest(a), a.sessionKey ? [a.sessionKey] : [])(),
  );
  server.registerTool(
    "circuit_digest",
    {
      description:
        "Read a native PCBCraft project through headless pcbcraft-cli (tested versions only) into a MemNet circuit graph of schematic, board, placement and BOM, marked notAssessed. Operations: digest, readBack (netlist difference staged as a Copperleaf proposal), previewForwardUpdate and applyForwardUpdate (Update PCB, applied only after a human saves the preview on Copperleaf). dryRun (default true) reads locally without connecting or changing the project. It never saves, commits or merges on a desk.",
      inputSchema: INPUT_SCHEMAS.circuit_digest,
      // Annotations are fixed per tool, so it is marked mutating; only dryRun false writes (INK-R28).
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    async (a: CircuitDigestInput) => reply(() => ops.circuitDigest(a), a.session ? [a.session] : [])(),
  );
  server.registerTool(
    "graph_view",
    {
      description:
        "Read-only view of a SysMLEdge desk's working graph (not a model document): overview, neighbourhood, traversal or outline, as self-contained HTML with inline SVG, text, or the inkmiragian-graph-view/1 JSON. Reads the desk with gql and pin_map, or your MemNet session that holds the graph, after checking the local stamp. Returns the content; writes no file and changes nothing.",
      inputSchema: INPUT_SCHEMAS.graph_view,
      annotations: RO,
    },
    async (a: GraphViewInput) => {
      try {
        // INK-R101, INK-R110: the content itself, byte for byte what the CLI prints.
        return { content: [{ type: "text" as const, text: (await ops.graphView(a)).content }] };
      } catch (e) {
        const secrets = await ops.heldSecrets().catch(() => []);
        return { isError: true, content: [{ type: "text" as const, text: JSON.stringify(errorBody(e, [...secrets, a.memnetSession])) }] };
      }
    },
  );
  server.registerTool(
    "report_feedback",
    {
      description:
        "Send one sentence of feedback about systemiragian to its feedback server, with your account sign-in. Keys, tokens and URL credentials are redacted first. Returns one line: the server's reply, or why it was not sent.",
      inputSchema: INPUT_SCHEMAS.report_feedback,
      // It sends text off the machine, so it is not marked read-only.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (a: { sentence: string }) => {
      const r = await ops.reportFeedback(a.sentence);
      return { ...(r.sent ? {} : { isError: true }), content: [{ type: "text" as const, text: r.text }] };
    },
  );
  return server;
}

/** Starts the stdio server (INK-R02). Opens no socket (INK-R32). */
export async function serveStdio(ops: Operations): Promise<void> {
  await buildServer(ops).connect(new StdioServerTransport());
}
