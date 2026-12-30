import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";
import { heldSecrets, knownDesks, resolveDesk, type AccountDeps, type ResolvedDesk } from "./account.js";
import { connectByAdapter, READ_ONLY_BY_ADAPTER, type Connect } from "./adapters/index.js";
import { connectSolidleaf, type SolidleafStage } from "./adapters/solidleaf.js";
import { digestMechanism, type MechanismDeps, type MechanismDigestInput } from "./mechanism/digest.js";
import { openTransport, type TransportDeps } from "./mechanism/transport.js";
import { buildGraphView } from "./graph-view/engine.js";
import type { GraphViewInput, GraphViewResult } from "./graph-view/types.js";
import { noSync } from "./adapters/datumleaf.js";
import { connectCopperleafCircuit, type CopperleafCircuitStage } from "./adapters/copperleaf-circuit.js";
import { closeHeldPreviews, digestCircuit, type CircuitDeps, type HeldPreview } from "./circuit/digest.js";
import type { CircuitDigestInput } from "./circuit/types.js";
import { configDir, loadLegacyLinks } from "./config.js";
import { reportFeedback, type FeedbackDeps } from "./feedback.js";
import { assertSafeFile, deskDiff, deskStatus, pull, stampVerify, type ClientFs, type DeskClient, type PullOpts, type Runner } from "./core.js";
import { Refusal, scrub } from "./errors.js";
import { assertRelayAllowed, relayCall } from "./relay.js";
import { digestSchematic, type DigestInput } from "schematic-digest";
import { STAMP_PATH } from "./stamp.js";
import { openStore } from "./store.js";

const exec = promisify(execFile);

/** Everything the surfaces (MCP, CLI) need; tests inject fakes. Git steps use the customer's own git and gh (INK-R20). */
export interface Deps {
  env: NodeJS.ProcessEnv;
  fs: ClientFs;
  run: Runner;
  connect: Connect;
  account: AccountDeps;
  /** Test seams of mechanism_digest (INK-R79, INK-R83); no tool input, flag or variable reaches them. */
  mechanism?: Partial<Pick<MechanismDeps, "launch" | "tested" | "servePort" | "fetch">>;
  /** Test seams of circuit_digest (INK-R87, INK-R94); no tool input, flag or variable reaches them. */
  circuit?: Partial<Pick<CircuitDeps, "launch" | "copperleaf" | "servePort" | "fetch">>;
  /** Test seams of the graph view (INK-R102); no tool input, flag or variable reaches them. */
  view?: Partial<Pick<TransportDeps, "servePort" | "fetch">>;
  /** Test seam of report_feedback (INK-R130); no tool input, flag or variable reaches it. */
  feedback?: Pick<FeedbackDeps, "fetch">;
}

export async function defaultDeps(cwd = process.cwd(), env: NodeJS.ProcessEnv = process.env, say: (l: string) => void = (l) => process.stderr.write(l + "\n")): Promise<Deps> {
  const dir = configDir(env, say);
  const root = resolve(cwd);
  return {
    env,
    connect: connectByAdapter,
    // The child keeps the customer's own environment, so git and gh use their own credentials. We never read them.
    run: async (cmd, args) => (await exec(cmd, args, { cwd: root, env })).stdout.trim(),
    fs: {
      read: (p) => readFile(`${root}/${p}`).catch(() => null),
      write: async (p, d) => {
        await mkdir(dirname(`${root}/${p}`), { recursive: true });
        await writeFile(`${root}/${p}`, d);
      },
    },
    account: {
      dir,
      store: await openStore(dir, env, undefined, undefined, say),
      fetch: async (url, init) => {
        const r = await fetch(url, init);
        return { status: r.status, json: () => r.json() as Promise<unknown> };
      },
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      now: () => Date.now(),
      say,
    },
  };
}

async function withDesk<T>(deps: Deps, name: string, fn: (desk: DeskClient, r: ResolvedDesk) => Promise<T>, before?: (r: ResolvedDesk) => void): Promise<T> {
  const attempt = async (forceRefresh: boolean): Promise<T> => {
    const r = await resolveDesk(deps.account, name, { forceRefresh });
    let desk: Awaited<ReturnType<Connect>> | null = null;
    try {
      before?.(r); // INK-R38: refuse before any connection is opened
      desk = await deps.connect(r);
      return await fn(desk, r);
    } catch (e) {
      // INK-R17: no credential in error text.
      if (e instanceof Refusal) throw new Refusal(e.code, scrub(e.message, [r.bearer]));
      throw new Error(scrub(e instanceof Error ? e.message : "failed", [r.bearer]));
    } finally {
      await desk?.close();
    }
  };
  try {
    return await attempt(false);
  } catch (e) {
    if (e instanceof Refusal && e.code === "tokenExpired") {
      const known = (await knownDesks(deps.account)).find((x) => x.link.desk === name);
      if (known?.kind === "account") return attempt(true); // one refresh, then give up
    }
    throw e;
  }
}

/** INK-R40 noSync: refuse before any connection, git step or write. */
function syncOnly(r: ResolvedDesk): void {
  if (r.link.adapter === "datumleaf") throw noSync();
}

/** INK-R83: the MemNet credential for one origin, kept like a desk key under a link with adapter `memnet`. */
async function memnetCredential(account: AccountDeps, origin: string): Promise<string | null> {
  for (const l of await loadLegacyLinks(account.dir)) {
    if (l.adapter === "memnet" && new URL(l.faceUrl).origin === origin) return account.store.get(`desk:${l.desk}`);
  }
  return null;
}

/** INK-R84: the user's own Solidleaf link for a project: the one naming it, else the only one naming none. */
async function solidleafClient(account: AccountDeps, projectId: string): Promise<SolidleafStage> {
  // A desk key only: an account token is never sent to Solidleaf.
  const links = (await knownDesks(account)).filter((k) => k.kind === "legacy" && k.link.adapter === "solidleaf");
  const open = links.filter((k) => !k.link.projectId);
  const hit = links.find((k) => k.link.projectId === projectId) ?? (open.length === 1 ? open[0] : undefined);
  if (!hit) {
    throw new Refusal("noSuchDesk", "no linked Solidleaf desk for that project; store your desk key with: systemiragian auth login --with-token --desk solidleaf --adapter solidleaf --face <url> --project <id> (key on stdin)");
  }
  return connectSolidleaf(await resolveDesk(account, hit.link.desk));
}

/** INK-R94: the user's own Copperleaf link: the one naming the project, else the only one. */
async function copperleafClient(account: AccountDeps, projectId: string | undefined): Promise<{ stage: CopperleafCircuitStage; projectId: string }> {
  // A desk key only: an account token is never sent to Copperleaf.
  const links = (await knownDesks(account)).filter((k) => k.kind === "legacy" && k.link.adapter === "copperleaf");
  const open = links.filter((k) => !k.link.projectId);
  const hit =
    projectId === undefined
      ? links.length === 1
        ? links[0]
        : undefined
      : (links.find((k) => k.link.projectId === projectId) ?? (open.length === 1 ? open[0] : undefined));
  const project = projectId ?? hit?.link.projectId;
  if (!hit || !project) {
    throw new Refusal("noSuchDesk", "no linked Copperleaf desk for that project; store your desk key with: systemiragian auth login --with-token --desk copperleaf --adapter copperleaf --face <url> --project <id> (key on stdin)");
  }
  return { stage: await connectCopperleafCircuit(await resolveDesk(account, hit.link.desk)), projectId: project };
}

/** INK-R05: one row per linked desk, never a token or key. */
export interface DeskRow {
  desk: string;
  adapter: string;
  hostName: string;
  projectId: string | null;
  signedIn: boolean;
  entitled: boolean;
}

/** A read-only view of one directory, relative to the working directory (INK-R101, INK-R103). */
function readOnlyFs(root: string): ClientFs {
  return {
    read: (p) => readFile(resolve(root, p)).catch(() => null),
    write: () => Promise.reject(new Error("the graph view writes nothing")),
  };
}

/** The operations behind both the MCP tools and the CLI commands (INK-R04). */
export function operations(deps: Deps) {
  // INK-R95: previews held by this process; a plan token is never written anywhere.
  const forwards = new Map<string, HeldPreview>();
  const ops = {
    async desksList(): Promise<DeskRow[]> {
      return (await knownDesks(deps.account)).map((k) => ({
        desk: k.link.desk,
        adapter: k.link.adapter,
        hostName: new URL(k.link.faceUrl).host,
        projectId: k.link.projectId ?? null,
        signedIn: k.signedIn,
        entitled: k.entitled,
      }));
    },
    deskStatus: (desk: string, file: string) => withDesk(deps, desk, (d) => deskStatus(d, deps.fs, file), syncOnly),
    deskDiff: (desk: string, file: string) => withDesk(deps, desk, (d) => deskDiff(d, deps.fs, file), syncOnly),
    deskPull: (desk: string, o: PullOpts) => withDesk(deps, desk, (d) => pull(d, deps.fs, deps.run, o), syncOnly),
    async deskCall(desk: string, tool: string, argsJson: string) {
      let args: unknown;
      try {
        args = JSON.parse(argsJson || "{}");
      } catch {
        throw new Refusal("usage", "argsJson is not valid JSON");
      }
      if (!args || typeof args !== "object" || Array.isArray(args)) throw new Refusal("usage", "argsJson must be a JSON object");
      const a = args as Record<string, unknown>;
      return withDesk(
        deps,
        desk,
        (d, r) => relayCall(d, [r.bearer], tool, a),
        (r) => assertRelayAllowed(r.link.adapter, READ_ONLY_BY_ADAPTER[r.link.adapter] ?? [], tool, a),
      );
    },
    /** Local only. `file` is the repo path of one applied file, or several; none means every file the stamp lists. The stamp is at `stamp`. */
    stampVerify(file?: string | string[], stamp: string = STAMP_PATH) {
      for (const f of file === undefined ? [] : Array.isArray(file) ? file : [file]) assertSafeFile(f);
      assertSafeFile(stamp);
      return stampVerify(deps.fs, file, stamp);
    },
    // INK-R48, INK-R58: a thin call to the schematic-digest package; no desk, account or credential.
    schematicDigest: (input: DigestInput) => digestSchematic(input, { env: deps.env }),
    // INK-R78: the thin call to the mechanism module (src/mechanism/).
    mechanismDigest: (input: MechanismDigestInput) =>
      digestMechanism(input, {
        ...deps.mechanism,
        env: deps.env,
        stateDir: deps.account.dir,
        credential: (origin) => memnetCredential(deps.account, origin),
        solidleaf: (projectId) => solidleafClient(deps.account, projectId),
      }),
    // INK-R86: the thin call to the circuit module (src/circuit/).
    circuitDigest: (input: CircuitDigestInput) =>
      digestCircuit(input, {
        env: deps.env,
        stateDir: deps.account.dir,
        credential: (origin) => memnetCredential(deps.account, origin),
        copperleaf: (projectId) => copperleafClient(deps.account, projectId),
        ...deps.circuit,
        forwards,
      }),
    // INK-R128, INK-R129: the one feedback operation of the tool and the CLI command.
    reportFeedback: (sentence: string) => reportFeedback(sentence, { ...deps.feedback, env: deps.env, account: deps.account }),
    closeCircuitSessions: () => closeHeldPreviews(forwards),
    heldSecrets: () => heldSecrets(deps.account),
    // INK-R101, INK-R110: the one view engine; the desk is read through the same relay as desk_call.
    graphView: (input: GraphViewInput): Promise<GraphViewResult> =>
      buildGraphView(input, {
        fsFor: (root) => (root === "." ? deps.fs : readOnlyFs(root)),
        desks: () => ops.desksList(),
        deskCall: (desk, tool, args) => ops.deskCall(desk, tool, JSON.stringify(args)),
        memnet: (endpoint) => openTransport(endpoint, { ...deps.view, credential: (origin) => memnetCredential(deps.account, origin) }),
        secrets: () => heldSecrets(deps.account),
      }),
  };
  return ops;
}

export type Operations = ReturnType<typeof operations>;
