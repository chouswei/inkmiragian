import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import type { GraphViewInput } from "./graph-view/types.js";
import { loginWithAccountToken, loginWithDeskKey, login, logout, refresh, status as authStatus, switchAccount } from "./account.js";
import { defaultDeps, operations, type Deps } from "./app.js";
import { DEFAULT_ACCOUNT_HOST } from "./config.js";
import { errorBody, Refusal } from "./errors.js";
import { notSent, type FeedbackOutcome } from "./feedback.js";
import { serveStdio } from "./mcp.js";
import { envVar } from "./rename.js";
import { CIRCUIT_OPERATIONS, type CircuitDigestInput } from "./circuit/types.js";
import { ATELIER_KEY_NAME, ATELIER_TICKET_NAME, connectAtelier } from "./adapters/atelier.js";
import { buildAtelierScoreSnapshot } from "./atelier-score.js";
import { createAtelierSession } from "./atelier-session.js";
import { buildAtelierGraphSnapshot, startAtelierViewServer, startLoopbackServer } from "./atelier-view.js";

/**
 * INK-R04, R26. The CLI is a thin layer over the same operations as the MCP tools. Results are compact JSON on
 * stdout, human prompts go to stderr. Exit codes: 0 ok, 1 drifted or refused, 2 usage or another caller input error.
 */
export interface Io {
  out(line: string): void;
  err(line: string): void;
  /** All of stdin (a token for --with-token). Never taken from argv. */
  stdin(): Promise<string>;
  /** atelier view: resolves when the user stops it (default: SIGINT or SIGTERM). Tests supply their own. */
  waitForStop?(): Promise<void>;
  /** atelier view: opens the page in a browser (default: the platform opener). Tests supply their own. */
  openUrl?(url: string): void;
}

interface Parsed {
  pos: string[];
  flags: Map<string, string | true>;
}

const BOOL_FLAGS = new Set(["with-token", "dry-run", "no-pr", "all", "no-open", "write", "prune", "ticket-stdin", "cross-check-urdf", "stage", "include-step", "include-renders", "current", "serve"]);
/** Flags that may be given more than once; the values are joined with a comma. */
const LIST_FLAGS = new Set(["node-kind", "edge-kind"]);
/** INK-R105: refusals that mean the caller asked for something that is not there. */
const INPUT_ERRORS = new Set(["usage", "unsupportedView", "nodeNotFound", "unknownKindFilter"]);

function parse(argv: string[]): Parsed {
  const pos: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const k = a.slice(2);
      if (BOOL_FLAGS.has(k)) flags.set(k, true);
      else {
        const v = argv[++i];
        // INK-R49: in --name=value the value may be a secret, so only the name is repeated.
        if (v === undefined) throw new Refusal("usage", `--${k.split("=")[0]} needs a value`);
        const before = flags.get(k);
        flags.set(k, LIST_FLAGS.has(k) && typeof before === "string" ? `${before},${v}` : v);
      }
    } else pos.push(a);
  }
  return { pos, flags };
}

const USAGE = `systemiragian mcp
systemiragian auth login [--host H] | auth login --with-token [--host H | --desk N --face URL [--adapter A] [--project P]] (token on stdin)
systemiragian auth logout [--desk N] | auth status | auth switch [--host H] | auth refresh
systemiragian desk list | desk status|diff <desk> <file> | desk pull <desk> [files...|--all] [--dry-run] [--no-pr] [--base B] [--title T] [--release Name@Letter] | desk call <desk> <tool> [argsJson]
systemiragian stamp verify [files...] [--stamp path]
systemiragian feedback ["<sentence>"]   (one sentence of feedback about systemiragian, as the argument or on stdin, at most 280 characters; keys and tokens are redacted first; needs auth login and SYSTEMIRAGIAN_FEEDBACK_URL, which has no default)
systemiragian view [desk] [--view overview|neighbourhood|traversal|outline] [--from NODE] [--depth N] [--node-kind K]... [--edge-kind K]... [--format html|text|json] [--output NEWFILE | --serve [--port N] [--no-open]] [--source desk|memnet] [--memnet-session S] [--memnet-endpoint URL] [--current] [--root DIR]   (read-only view of a SysMLEdge desk's working graph; needs a fresh pull; writes to stdout, never overwrites a file)
systemiragian schematic digest <file> --doc D [--session S] [--dry-run | --write] [--prune] [--port N]   (Eagle 6+ / Fusion .sch into a MemNet circuit graph; default is a dry run; --write needs the local serve started by: schematic-digest memnet up)
systemiragian mechanism digest <file> --doc D [--session S] [--endpoint URL] [--dry-run | --write] [--prune] [--cross-check-urdf] [--stage --project P]   (SolidCraft .sc through headless solidcraft-cli into a MemNet mechanism graph; default is a dry run; --write goes to the local memnet serve, or to --endpoint, a gateway on loopback http or tailnet https whose credential is stored with: auth login --with-token --desk memnet --adapter memnet --face URL; --stage also stages a proposal on your Solidleaf desk, never saved)
systemiragian circuit digest <file> --doc D [--operation digest|readBack|previewForwardUpdate|applyForwardUpdate] [--session S] [--endpoint URL] [--dry-run | --write] [--prune] [--include-step] [--include-renders] [--stage] [--project P] [--proposal ID] [--export-fabrication DIR]   (native PCBCraft project folder, project.json or .pc through headless pcbcraft-cli into a MemNet circuit graph; default is a dry run; --stage and readBack stage a proposal on your Copperleaf desk, never saved; a preview ends with the command, so apply a saved preview from the MCP server that made it)
systemiragian atelier view [--session S] [--port N] [--no-open] [--ticket-stdin]   (local 127.0.0.1-only, read-only graph page of one Atelier session, with a score mode at /score; the Atelier key is read from the keychain, store it with: auth login --with-token --desk atelier --adapter atelier --face https://atelier.inkmirage.xyz/mcp; a read-only Atelier UserTicket is also needed, except for the session shared: store it with: auth login --with-token --desk atelier-ticket --adapter atelier --face https://atelier.inkmirage.xyz/mcp, or give it on stdin with --ticket-stdin)
systemiragian help [command] | systemiragian [command [subcommand]] --help | -h   (prints this usage on stdout, exit 0)
tokens: OS keychain, else a 0600 file; SYSTEMIRAGIAN_KEYCHAIN=auto|keychain|file overrides (default auto)
desks: sysmledge (read and sync), datumleaf (public, read only, 13 read tools incl. neighbors, traverse, path, guide: desk call datumleaf <read tool>; no login), endleaf and copperleaf (stubs; circuit digest has its own proposal-only copperleaf link), solidleaf (mechanism digest proposals only)`;

/** INK-R41: --help, -h or help anywhere a flag may be (not as the value of another flag). */
function wantsHelp(argv: string[]): boolean {
  if (argv[0] === "help") return true;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--help" || a === "-h") return true;
    if (a.startsWith("--") && !BOOL_FLAGS.has(a.slice(2))) i++; // skip the flag's value
  }
  return false;
}

function waitForSignal(): Promise<void> {
  return new Promise((r) => {
    process.once("SIGINT", () => r());
    process.once("SIGTERM", () => r());
  });
}

/** INK-R43: best effort, the URL is loopback and carries no credential. */
function openUrl(url: string): void {
  const [cmd, args]: [string, string[]] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try {
    spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  } catch {
    /* no opener: the URL was printed */
  }
}

/** INK-R129: parsed apart from the flags, so a sentence may start with "--". No argument is ever echoed. */
async function feedback(args: string[], io: Io, depsIn?: Deps): Promise<number> {
  const separated = args[0] === "--";
  const rest = separated ? args.slice(1) : args;
  let r: FeedbackOutcome;
  if (rest.length > 1 || (!separated && /^--\S*$/.test(rest[0] ?? ""))) {
    r = notSent("give the sentence as one quoted argument or on standard input, and no flags", 2);
  } else {
    try {
      const sentence = rest[0] ?? (await io.stdin());
      r = await operations(depsIn ?? (await defaultDeps(process.cwd(), process.env, io.err))).reportFeedback(sentence);
    } catch {
      r = notSent("systemiragian could not read its input or settings");
    }
  }
  io.out(r.text);
  return r.exit;
}

export async function main(argv: string[], io: Io, depsIn?: Deps): Promise<number> {
  let secrets: string[] = [];
  const print = (v: unknown): void => io.out(JSON.stringify(v));
  try {
    if (wantsHelp(argv)) {
      io.out(USAGE); // INK-R41: stdout, exit 0, before flag parsing and before any dependency is opened
      return 0;
    }
    if (argv[0] === "feedback") return await feedback(argv.slice(1), io, depsIn);
    const { pos, flags } = parse(argv);
    const flag = (k: string): string | undefined => {
      const v = flags.get(k);
      return typeof v === "string" ? v : undefined;
    };
    const [a, b] = pos;
    if (!a) {
      io.err(USAGE);
      return 2;
    }
    if (a === "stamp" && b === "verify") {
      const files = pos.slice(2);
      // Local only: no deps, no network, no token (INK-R10).
      const { stampVerify } = await import("./core.js");
      const { assertSafeFile } = await import("./core.js");
      const { readFile } = await import("node:fs/promises");
      for (const f of files) assertSafeFile(f);
      const stamp = flag("stamp") ?? "sysml-models/.desk-rev";
      assertSafeFile(stamp);
      const r = await stampVerify({ read: (p) => readFile(p).catch(() => null), write: async () => {} }, files.length > 0 ? files : undefined, stamp);
      print(r);
      return r.ok ? 0 : r.code === "usage" ? 2 : 1;
    }
    if (a === "schematic" && b === "digest") {
      // INK-R48, INK-R58: a thin call to the schematic-digest package, so no deps, keychain or token. The session id is never echoed (INK-R49).
      const [, , file, extra] = pos;
      const doc = flag("doc");
      const session = flag("session");
      if (session) secrets = [session];
      if (!file || extra !== undefined || !doc) throw new Refusal("usage", USAGE);
      if (flags.has("write") && flags.has("dry-run")) throw new Refusal("usage", "give --dry-run or --write, not both");
      const port = flag("port");
      const { digestSchematic } = await import("schematic-digest");
      const input = {
        file,
        doc,
        dryRun: !flags.has("write"),
        prune: flags.has("prune"),
        ...(session !== undefined ? { session } : {}),
        ...(port !== undefined ? { port: Number(port) } : {}),
      };
      print(await digestSchematic(input, { env: depsIn?.env ?? process.env }));
      return 0;
    }
    const deps = depsIn ?? (await defaultDeps(process.cwd(), process.env, io.err));
    const ops = operations(deps);
    secrets = await ops.heldSecrets();
    if (a === "mcp") {
      // INK-R95: a held preview session ends when the client goes away.
      process.stdin.once("end", () => void ops.closeCircuitSessions());
      await serveStdio(ops);
      return 0; // the transport keeps the process alive until stdin closes
    }
    if (a === "auth") {
      const ac = deps.account;
      switch (b) {
        case "login": {
          if (flags.get("with-token") === true) {
            const token = (await io.stdin()).trim();
            if (!token) throw new Refusal("usage", "put the token on stdin");
            secrets = [...secrets, token]; // INK-R17: a refusal below never echoes the token it was given
            const desk = flag("desk");
            if (desk) {
              const face = flag("face");
              if (!face) throw new Refusal("usage", "legacy login needs --face <url>");
              await loginWithDeskKey(ac, { desk, adapter: flag("adapter") ?? "sysmledge", faceUrl: face, ...(flag("project") ? { projectId: flag("project")! } : {}), key: token });
              print({ ok: true, desk, stored: ac.store.kind });
            } else {
              const p = await loginWithAccountToken(ac, flag("host") ?? DEFAULT_ACCOUNT_HOST, token);
              print({ ok: true, account: p.account, host: p.host, desks: p.desks.map((x) => x.desk), expiresAt: p.expiresAt, stored: ac.store.kind });
            }
            return 0;
          }
          const p = await login(ac, flag("host") ?? DEFAULT_ACCOUNT_HOST);
          print({ ok: true, account: p.account, host: p.host, desks: p.desks.map((x) => x.desk), expiresAt: p.expiresAt, stored: ac.store.kind });
          return 0;
        }
        case "logout": {
          print({ ok: true, ...(await logout(ac, flag("desk"))) });
          return 0;
        }
        case "status": {
          const s = await authStatus(ac);
          print({ ok: true, ...s });
          return s.signedIn || s.legacyDesks.length > 0 ? 0 : 1;
        }
        case "switch":
          print({ ok: true, ...(await switchAccount(ac, flag("host"))) });
          return 0;
        case "refresh": {
          const p = await refresh(ac);
          print({ ok: true, account: p.account, expiresAt: p.expiresAt });
          return 0;
        }
        default:
          throw new Refusal("usage", USAGE);
      }
    }
    if (a === "mechanism" && b === "digest") {
      // INK-R78, INK-R83: the same core as the mechanism_digest tool. No flag takes a key; the session id is never echoed.
      const known = ["doc", "session", "endpoint", "dry-run", "write", "prune", "cross-check-urdf", "stage", "project"];
      const session = flag("session");
      if (session) secrets = [...secrets, session];
      const [, , file, extra] = pos;
      const doc = flag("doc");
      if (!file || extra !== undefined || !doc || [...flags.keys()].some((k) => !known.includes(k))) throw new Refusal("usage", USAGE);
      if (flags.has("write") && flags.has("dry-run")) throw new Refusal("usage", "give --dry-run or --write, not both");
      const endpoint = flag("endpoint");
      const project = flag("project");
      print(
        await ops.mechanismDigest({
          filePath: file,
          docKey: doc,
          dryRun: !flags.has("write"),
          prune: flags.has("prune"),
          crossCheckUrdf: flags.has("cross-check-urdf"),
          stageToSolidleaf: flags.has("stage"),
          ...(session !== undefined ? { sessionKey: session } : {}),
          ...(endpoint !== undefined ? { memnetEndpoint: endpoint } : {}),
          ...(project !== undefined ? { solidleafProject: project } : {}),
        }),
      );
      return 0;
    }
    if (a === "circuit" && b === "digest") {
      // INK-R86: the same core as the circuit_digest tool. No flag takes a key; the session id is never echoed.
      const known = ["doc", "operation", "session", "endpoint", "dry-run", "write", "prune", "include-step", "include-renders", "stage", "project", "proposal", "export-fabrication"];
      const session = flag("session");
      if (session) secrets = [...secrets, session];
      const [, , file, extra] = pos;
      const doc = flag("doc");
      const operation = flag("operation");
      if (!file || extra !== undefined || !doc || [...flags.keys()].some((k) => !known.includes(k))) throw new Refusal("usage", USAGE);
      if (operation !== undefined && !(CIRCUIT_OPERATIONS as readonly string[]).includes(operation)) throw new Refusal("usage", USAGE);
      if (flags.has("write") && flags.has("dry-run")) throw new Refusal("usage", "give --dry-run or --write, not both");
      const endpoint = flag("endpoint");
      const project = flag("project");
      const proposal = flag("proposal");
      const fabrication = flag("export-fabrication");
      const input: CircuitDigestInput = {
        filePath: file,
        docKey: doc,
        dryRun: !flags.has("write"),
        prune: flags.has("prune"),
        includeStep: flags.has("include-step"),
        includeRenders: flags.has("include-renders"),
        stageToCopperleaf: flags.has("stage"),
        ...(operation !== undefined ? { operation: operation as (typeof CIRCUIT_OPERATIONS)[number] } : {}),
        ...(session !== undefined ? { session } : {}),
        ...(endpoint !== undefined ? { memnetEndpoint: endpoint } : {}),
        ...(project !== undefined ? { copperleafProject: project } : {}),
        ...(proposal !== undefined ? { forwardProposalId: proposal } : {}),
        ...(fabrication !== undefined ? { exportFabricationTo: fabrication } : {}),
      };
      try {
        print(await ops.circuitDigest(input));
      } finally {
        await ops.closeCircuitSessions();
      }
      return 0;
    }
    if (a === "desk") {
      if (b === "list") {
        print({ ok: true, desks: await ops.desksList() });
        return 0;
      }
      const [, , desk, third, fourth] = pos;
      if (!desk || (!third && !(b === "pull" && flags.get("all") === true))) throw new Refusal("usage", USAGE);
      if (b === "status") {
        const r = await ops.deskStatus(desk, third!);
        print(r);
        return r.syncState === "inSync" ? 0 : 1;
      }
      if (b === "diff") {
        const r = await ops.deskDiff(desk, third!);
        print(r);
        return r.state === "same" ? 0 : 1;
      }
      if (b === "pull") {
        print(
          await ops.deskPull(desk, {
            files: pos.slice(3),
            all: flags.get("all") === true,
            dryRun: flags.get("dry-run") === true,
            openPr: flags.get("no-pr") !== true,
            ...(flag("base") ? { base: flag("base")! } : {}),
            ...(flag("title") !== undefined ? { title: flag("title")! } : {}),
            ...(flag("release") !== undefined ? { release: flag("release")! } : {}),
          }),
        );
        return 0;
      }
      if (b === "call") {
        print(await ops.deskCall(desk, third!, fourth ?? "{}"));
        return 0;
      }
    }
    if (a === "view") {
      // INK-R101: the same input and engine as the graph_view tool. The session id is never echoed.
      const known = ["view", "from", "depth", "node-kind", "edge-kind", "format", "output", "serve", "port", "no-open", "source", "memnet-session", "memnet-endpoint", "current", "root"];
      const session = flag("memnet-session");
      if (session) secrets = [...secrets, session];
      const [, desk, extra] = pos;
      if (extra !== undefined || [...flags.keys()].some((k) => !known.includes(k))) throw new Refusal("usage", USAGE);
      const serve = flags.has("serve");
      const output = flag("output");
      const format = flag("format");
      if (serve && output !== undefined) throw new Refusal("usage", "give --serve or --output, not both");
      if (serve && format !== undefined && format !== "html") throw new Refusal("usage", "--serve serves the HTML page; leave --format out");
      if (!serve && (flags.has("port") || flags.has("no-open"))) throw new Refusal("usage", "--port and --no-open go with --serve");
      const port = flag("port") === undefined ? 0 : Number(flag("port"));
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Refusal("usage", "--port must be 0 to 65535");
      const set = <K extends keyof GraphViewInput>(key: K, value: GraphViewInput[K] | undefined): Partial<GraphViewInput> => (value === undefined ? {} : { [key]: value });
      const view = await ops.graphView({
        ...set("rootDirectory", flag("root")),
        ...set("desk", desk),
        ...set("source", flag("source")),
        ...set("memnetSession", session),
        ...set("memnetEndpoint", flag("memnet-endpoint")),
        ...set("viewKind", flag("view")),
        ...set("fromNode", flag("from")),
        ...set("depth", flag("depth") === undefined ? undefined : Number(flag("depth"))),
        ...set("nodeKinds", flag("node-kind")?.split(",")),
        ...set("edgeKinds", flag("edge-kind")?.split(",")),
        ...set("outputFormat", format),
        ...set("currentRevision", flags.has("current") ? true : undefined),
      });
      if (output !== undefined) {
        try {
          await writeFile(output, `${view.content}\n`, { flag: "wx" });
        } catch (e) {
          if ((e as { code?: string }).code === "EEXIST") throw new Refusal("viewOutputExists", `${output} already exists; --output only creates a new file`);
          throw new Refusal("usage", `--output ${output} cannot be created`);
        }
        print({ ok: true, output });
      } else if (serve) {
        const server = await startLoopbackServer({ bindPort: port }, (path, res, send) =>
          path === "/" ? send(res, 200, "text/html; charset=utf-8", view.content) : send(res, 404, "application/json", JSON.stringify({ ok: false, code: "usage", message: "not found" })),
        );
        try {
          print({ ok: true, url: server.url, port: server.port, readOnly: true });
          if (!flags.has("no-open")) (io.openUrl ?? openUrl)(server.url);
          await (io.waitForStop ?? waitForSignal)();
        } finally {
          await server.close();
        }
      } else io.out(view.content);
      return 0;
    }
    if (a === "atelier" && b === "view") {
      // INK-R46: neither credential is ever an argument. The flag is not echoed, since its name may carry a value.
      if ([...flags.keys()].some((k) => !["session", "port", "no-open", "ticket-stdin"].includes(k))) {
        throw new Refusal("usage", "atelier view takes only --session, --port, --no-open and --ticket-stdin; a key or ticket is never an argument");
      }
      const sessionName = flag("session") ?? envVar(deps.env, "ATELIER_SESSION", io.err).value; // INK-R115, INK-R116
      if (!sessionName) throw new Refusal("usage", "atelier view needs --session <name> (or SYSTEMIRAGIAN_ATELIER_SESSION)");
      const port = flag("port") === undefined ? 0 : Number(flag("port"));
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Refusal("usage", "--port must be 0 to 65535");
      const piped = flags.get("ticket-stdin") === true ? (await io.stdin()).trim() : undefined;
      if (piped === "") throw new Refusal("usage", "put the ticket on stdin");
      const key = await deps.account.store.get(ATELIER_KEY_NAME);
      const ticket = piped ?? (await deps.account.store.get(ATELIER_TICKET_NAME));
      secrets = [...secrets, ...[key, ticket].filter((s): s is string => !!s).map((s) => s.trim())];
      const atelier = await connectAtelier(deps.account.store, { session: sessionName, ...(piped !== undefined ? { ticket: piped } : {}) });
      const viewDeps = {
        atelier,
        // INK-R67: one cache for both pages, for as long as the server runs.
        session: createAtelierSession(atelier, sessionName),
        lookups: new Map<string, { at: number; value: Promise<unknown> }>(),
        async deskRev(projectId: string) {
          const row = (await ops.desksList()).find((d) => d.adapter === "sysmledge" && d.projectId === projectId);
          if (!row) return null;
          const r = (await ops.deskCall(row.desk, "rev_status", "{}")) as Record<string, unknown>;
          return typeof r["rev.sha"] === "string" ? r["rev.sha"] : null;
        },
        datumleaf: (tool: string, args: Record<string, unknown>) => ops.deskCall("datumleaf", tool, JSON.stringify(args)) as Promise<Record<string, unknown>>,
      };
      const server = await startAtelierViewServer({ sessionName, bindHost: "127.0.0.1", bindPort: port, openBrowser: flags.get("no-open") !== true }, () => buildAtelierGraphSnapshot(viewDeps, sessionName, secrets), secrets, () => buildAtelierScoreSnapshot(viewDeps, sessionName, secrets));
      try {
        print({ ok: true, url: server.url, scoreUrl: `${server.url}score`, port: server.port, session: sessionName, readOnly: true });
        if (flags.get("no-open") !== true) (io.openUrl ?? openUrl)(server.url);
        await (io.waitForStop ?? waitForSignal)();
      } finally {
        await server.close();
        await atelier.close();
      }
      return 0;
    }
    throw new Refusal("usage", USAGE);
  } catch (e) {
    const body = errorBody(e, secrets);
    io.out(JSON.stringify(body));
    return INPUT_ERRORS.has(body.code) ? 2 : 1;
  }
}
