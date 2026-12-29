import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";
import { heldSecrets, knownDesks, resolveDesk, type AccountDeps, type ResolvedDesk } from "./account.js";
import { connectByAdapter, READ_ONLY_BY_ADAPTER, type Connect } from "./adapters/index.js";
import { noSync } from "./adapters/datumleaf.js";
import { configDir } from "./config.js";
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
}

export async function defaultDeps(cwd = process.cwd(), env: NodeJS.ProcessEnv = process.env, say: (l: string) => void = (l) => process.stderr.write(l + "\n")): Promise<Deps> {
  const dir = configDir(env);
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

/** INK-R05: one row per linked desk, never a token or key. */
export interface DeskRow {
  desk: string;
  adapter: string;
  hostName: string;
  projectId: string | null;
  signedIn: boolean;
  entitled: boolean;
}

/** The operations behind both the MCP tools and the CLI commands (INK-R04). */
export function operations(deps: Deps) {
  return {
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
    heldSecrets: () => heldSecrets(deps.account),
  };
}

export type Operations = ReturnType<typeof operations>;
