import { Refusal } from "./errors.js";
import { formatStamp, parseStamp, sha256Hex, type DeskStamp } from "./stamp.js";

/**
 * INK-R01, INK-R23. What the core needs from one online desk (the adapter port). The CLI and MCP back it
 * with the desk's MCP face; tests inject a fake. Ported from SysMLEdge's DeskClient (#327), extended with
 * the adapter id, file layout, the read-only allowlist and a relay call. There is no propose (INK-R12).
 */
export interface DeskClient {
  id: "sysmledge" | "endleaf" | "copperleaf";
  /** Repo-relative path of the stamp file. */
  stampPath: string;
  /** Repo-relative path of the applied file for a desk file path. */
  appliedPath(file: string): string;
  /** Desk tool names desk_call may relay (INK-R11). */
  readOnlyCalls: readonly string[];
  /** The desk rev and the sha256 of that file (null when the desk has no such file). */
  status(file: string): Promise<{ projectId: string; rev: string; fileSha256: string | null }>;
  /** The desk's bytes of one file. Throws Refusal emptyExport when the export is empty (INK-R31). */
  exportFile(file: string): Promise<Buffer>;
  /** Relay one tool call to the online desk's MCP. Returns the parsed reply. The adapter adds the credential. */
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
}

export interface ClientFs {
  read(path: string): Promise<Buffer | null>;
  write(path: string, data: Buffer | string): Promise<void>;
}

/** Runs a local program (git, gh) in the repo with the customer's own credentials; returns trimmed stdout, throws on non-zero exit. */
export type Runner = (cmd: "git" | "gh", args: string[]) => Promise<string>;

export interface PullOpts {
  /** Desk path of the applied file, e.g. models/Root.sysml. */
  file: string;
  /** Push and open a PR after the commit (needs git remote and gh). Default true. */
  openPr?: boolean;
  base?: string;
  /** Plan only: no branch, no write. */
  dryRun?: boolean;
}

/** A desk file path is relative and stays inside the desk tree (INK-R21: no path outside the applied file). */
export function assertSafeFile(file: string): void {
  if (!file || file.startsWith("/") || file.includes("\\") || file.includes("\0") || file.split("/").some((p) => p === ".." || p === "")) {
    throw new Refusal("usage", "give a relative desk path such as models/Root.sysml");
  }
}

/** INK-R06. noFile = the desk has no such file. */
export interface StatusResult {
  state: "inSync" | "drifted" | "noFile" | "localEdit";
  deskRev: string | null;
  deskSha256: string | null;
  /** sha256 of the repo's applied file, null when absent. */
  fileSha256: string | null;
  stampSha256: string | null;
  stampRev: string | null;
  projectId: string | null;
}

export async function deskStatus(desk: DeskClient, fs: ClientFs, file: string): Promise<StatusResult> {
  assertSafeFile(file);
  const d = await desk.status(file);
  const raw = await fs.read(desk.stampPath);
  const stamp = raw ? parseStamp(raw.toString("utf8")) : null;
  const localBytes = await fs.read(desk.appliedPath(file));
  const fileSha256 = localBytes ? sha256Hex(localBytes) : null;
  const base = { deskRev: d.rev, deskSha256: d.fileSha256, fileSha256, stampSha256: stamp?.sha256 ?? null, stampRev: stamp?.rev ?? null, projectId: d.projectId };
  if (d.fileSha256 === null) return { ...base, state: "noFile" };
  if (stamp && fileSha256 !== null && fileSha256 !== stamp.sha256) return { ...base, state: "localEdit" };
  if (stamp && stamp.projectId === d.projectId && stamp.sha256 === d.fileSha256) return { ...base, state: "inSync" };
  return { ...base, state: "drifted" };
}

/** The desk's current bytes for one file, checked against the status hash. */
async function fetchDeskFile(desk: DeskClient, file: string, expectSha: string): Promise<Buffer> {
  const data = await desk.exportFile(file);
  if (data.length === 0) throw new Refusal("emptyExport", "the desk returned an empty file; nothing was written");
  if (sha256Hex(data) !== expectSha) throw new Refusal("stampMismatch", "the exported file does not match the sha256 the desk reported (desk moved during the pull); retry");
  return data;
}

/** INK-R08. noop true when in sync or when the desk has no file (reason says which). */
export interface PullResult {
  noop: boolean;
  dryRun: boolean;
  reason?: "inSync" | "noFile";
  branch: string | null;
  prUrl: string | null;
  commitSha: string | null;
  rev: string | null;
  sha256: string | null;
}

async function git(run: Runner, cmd: "git" | "gh", args: string[]): Promise<string> {
  try {
    return await run(cmd, args);
  } catch (e) {
    const first = (e instanceof Error ? e.message : "failed").split("\n")[0]!.slice(0, 300);
    throw new Refusal("gitFailed", `${cmd} ${args[0] ?? ""} failed: ${first}`);
  }
}

/**
 * INK-R08, R09, R13, R20, R21, R31, R33. No-op when in sync; otherwise branch desk-pull/<rev>, write exactly the
 * applied file and the stamp, commit only those two paths, push the new branch and open a PR with the customer's
 * own gh. Never merges, never pushes the default branch, never forces.
 */
export async function pull(desk: DeskClient, fs: ClientFs, run: Runner, opts: PullOpts): Promise<PullResult> {
  assertSafeFile(opts.file);
  const dryRun = opts.dryRun === true;
  const empty = { noop: true, dryRun, branch: null, prUrl: null, commitSha: null, rev: null, sha256: null };
  if ((await git(run, "git", ["status", "--porcelain"])) !== "") {
    throw new Refusal("dirtyTree", "the working tree has uncommitted changes; commit or stash them first. Nothing was written");
  }
  const st = await deskStatus(desk, fs, opts.file);
  if (st.state === "noFile") return { ...empty, reason: "noFile" };
  if (st.state === "inSync") return { ...empty, reason: "inSync", rev: st.stampRev, sha256: st.stampSha256 };
  if (st.state === "localEdit") {
    throw new Refusal("localEditPresent", `${desk.appliedPath(opts.file)} differs from its stamp; commit or revert your edit first. Nothing was written`);
  }
  const deskRev = st.deskRev!;
  const data = await fetchDeskFile(desk, opts.file, st.deskSha256!);
  const sha256 = sha256Hex(data);
  const branch = `desk-pull/${deskRev.slice(0, 12)}`;
  if (dryRun) return { noop: false, dryRun, branch, prUrl: null, commitSha: null, rev: deskRev, sha256 };
  const applied = desk.appliedPath(opts.file);
  const stamp: DeskStamp = { projectId: st.projectId!, rev: deskRev, sha256, desk: desk.id };
  await git(run, "git", ["checkout", "-b", branch]);
  await fs.write(applied, data);
  await fs.write(desk.stampPath, formatStamp(stamp));
  await git(run, "git", ["add", applied, desk.stampPath]);
  // Pathspec after `--`: commit only these two files, never anything else the user already staged.
  await git(run, "git", ["commit", "-m", `${desk.id}: pull ${opts.file} from the desk at ${deskRev.slice(0, 12)}`, "--", applied, desk.stampPath]);
  const commitSha = (await git(run, "git", ["rev-parse", "HEAD"])) || null;
  let prUrl: string | null = null;
  if (opts.openPr !== false) {
    await git(run, "git", ["push", "-u", "origin", branch]);
    const args = ["pr", "create", "--title", `Pull ${opts.file} from the desk at ${deskRev.slice(0, 12)}`, "--body", `Applied file synced from the desk. rev ${deskRev}, sha256 ${sha256}. Review and merge by hand.`, "--head", branch];
    if (opts.base) args.push("--base", opts.base);
    prUrl = (await git(run, "gh", args)) || null;
  }
  return { noop: false, dryRun, branch, prUrl, commitSha, rev: deskRev, sha256 };
}

/** INK-R10. */
export type StampVerifyResult = { ok: true; rev: string; sha256: string } | { ok: false; code: "stampMismatch" | "usage"; reason: "noStamp" | "noFile" | "drift"; message: string };

/** Local only: the applied file's sha256 equals the stamp. Needs no key and no network. */
export async function stampVerify(fs: ClientFs, applied: string, stampPath: string): Promise<StampVerifyResult> {
  const raw = await fs.read(stampPath);
  const stamp = raw ? parseStamp(raw.toString("utf8")) : null;
  if (!stamp) return { ok: false, code: "stampMismatch", reason: "noStamp", message: `no complete stamp at ${stampPath}` };
  const data = await fs.read(applied);
  if (!data) return { ok: false, code: "stampMismatch", reason: "noFile", message: `${applied} does not exist` };
  const actual = sha256Hex(data);
  if (actual !== stamp.sha256) {
    return { ok: false, code: "stampMismatch", reason: "drift", message: `DRIFT: ${applied} sha256 ${actual} != stamp ${stamp.sha256} (rev ${stamp.rev})` };
  }
  return { ok: true, rev: stamp.rev, sha256: stamp.sha256 };
}

/** INK-R07. */
export type DiffResult =
  | { state: "noFile"; reason: string }
  | { state: "same"; sha256: string }
  | { state: "different"; localSha256: string | null; deskSha256: string; deskRev: string; diff: string; truncated: boolean };

const DIFF_MAX_LINES = 3000;
const DIFF_MAX_OUT = 200;

/** Line diff of the desk's current file against the repo's applied file (read-only). */
export async function deskDiff(desk: DeskClient, fs: ClientFs, file: string): Promise<DiffResult> {
  assertSafeFile(file);
  const d = await desk.status(file);
  if (d.fileSha256 === null) return { state: "noFile", reason: `the desk has no file ${file}` };
  const local = await fs.read(desk.appliedPath(file));
  if (local && sha256Hex(local) === d.fileSha256) return { state: "same", sha256: d.fileSha256 };
  const remote = await fetchDeskFile(desk, file, d.fileSha256);
  const a = (local ?? Buffer.alloc(0)).toString("utf8").split("\n");
  const b = remote.toString("utf8").split("\n");
  const { text, truncated } = lineDiff(a, b);
  return { state: "different", localSha256: local ? sha256Hex(local) : null, deskSha256: d.fileSha256, deskRev: d.rev, diff: text, truncated };
}

/** Small LCS diff: "-" lines only in the repo copy, "+" lines only on the desk. Capped. */
export function lineDiff(a: string[], b: string[]): { text: string; truncated: boolean } {
  if (a.length > DIFF_MAX_LINES || b.length > DIFF_MAX_LINES) {
    return { text: `(files too large to diff: ${a.length} vs ${b.length} lines; compare the sha256 values)`, truncated: true };
  }
  const n = a.length;
  const m = b.length;
  const t: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i]![j] = a[i] === b[j] ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!);
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      i++;
      j++;
    } else if (j < m && (i === n || t[i]![j + 1]! >= t[i + 1]![j]!)) out.push(`+${b[j++]}`);
    else out.push(`-${a[i++]}`);
  }
  const truncated = out.length > DIFF_MAX_OUT;
  return { text: out.slice(0, DIFF_MAX_OUT).join("\n"), truncated };
}
