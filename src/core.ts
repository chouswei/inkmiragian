import { Refusal, scrub } from "./errors.js";
import { DESK_ID_RE, formatStamp, parseStamp, RELEASE_RE, sha256Hex, stampShaFor, type DeskStamp, type StampFile } from "./stamp.js";

/**
 * INK-R01, INK-R23. What the core needs from one online desk (the adapter port). The CLI and MCP back it
 * with the desk's MCP face; tests inject a fake. Ported from SysMLEdge's DeskClient (#327), extended with
 * the adapter id, file layout, the read-only allowlist and a relay call. There is no propose (INK-R12).
 */
export interface DeskClient {
  id: "sysmledge" | "endleaf" | "copperleaf" | "datumleaf";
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
  /** Desk paths of every file the desk exports for the project (INK-R08: pull --all). */
  listFiles(): Promise<string[]>;
  /** Relay one tool call to the online desk's MCP. Returns the parsed reply. The adapter adds the credential. */
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
  /**
   * The desk sharing ticket file the desk's export carries for the owner or ticket holder (SysMLEdge 0.13.0, #377), with its
   * repo-relative path; null when the export has none. Optional: an adapter without sharing leaves it out. The bytes are
   * written to the repo and never logged, returned or put in a git or gh argument (INK-R37).
   */
  deskAccess?(): Promise<{ path: string; data: Buffer } | null>;
}

export interface ClientFs {
  read(path: string): Promise<Buffer | null>;
  write(path: string, data: Buffer | string): Promise<void>;
}

/** Runs a local program (git, gh) in the repo with the customer's own credentials; returns trimmed stdout, throws on non-zero exit. */
export type Runner = (cmd: "git" | "gh", args: string[]) => Promise<string>;

export interface PullOpts {
  /** Desk path of one applied file, e.g. models/Root.sysml. Joined with `files`. */
  file?: string;
  /** More desk paths; all go onto one branch and one commit. */
  files?: string[];
  /** Every file the desk exports. */
  all?: boolean;
  /** Push and open a PR after the commit (needs git remote and gh). Default true. */
  openPr?: boolean;
  base?: string;
  /** PR title. Default: "Pull <files|release X> from the desk at <rev>". One line, at most 200 characters (INK-R08). */
  title?: string;
  /** Pull a release, written Name@Letter (INK-R37): the stamp then carries a `release:` line and the commit and PR name it. */
  release?: string;
  /** Plan only: no branch, no write. */
  dryRun?: boolean;
}

const TITLE_MAX = 200;

/** A PR title from the caller: one line, trimmed, at most TITLE_MAX characters, no credential-shaped text. */
export function cleanTitle(raw: string): string {
  const t = scrub(raw.replace(/[\r\n\0\t]+/g, " ").trim());
  if (!t || t.length > TITLE_MAX) throw new Refusal("usage", `--title must be 1 to ${TITLE_MAX} characters on one line`);
  return t;
}

/** The release ref, trimmed, or a usage refusal when it is not Name@Letter. */
export function cleanRelease(raw: string): string {
  const r = raw.trim();
  if (!RELEASE_RE.test(r)) throw new Refusal("usage", "a release is written Name@Letter, for example Drone@C");
  return r;
}

/** A desk file path is relative and stays inside the desk tree (INK-R21: no path outside the applied file). */
export function assertSafeFile(file: string): void {
  if (!file || file.startsWith("/") || file.includes("\\") || file.includes("\0") || file.split("/").some((p) => p === ".." || p === "")) {
    throw new Refusal("usage", "give a relative desk path such as models/Root.sysml");
  }
}

/** INK-R06. noFile = the desk has no such file. */
export interface StatusResult {
  syncState: "inSync" | "drifted" | "noFile" | "localEdit";
  deskRev: string | null;
  deskSha256: string | null;
  /** sha256 of the repo's applied file, null when absent. */
  fileSha256: string | null;
  stampSha256: string | null;
  stampRev: string | null;
  projectId: string | null;
}

/** `release`: a release pull counts a file as in sync only when the stamp already names that release (INK-R37). */
export async function deskStatus(desk: DeskClient, fs: ClientFs, file: string, release?: string): Promise<StatusResult> {
  assertSafeFile(file);
  const d = await desk.status(file);
  if (!DESK_ID_RE.test(d.rev) || !DESK_ID_RE.test(d.projectId)) throw new Refusal("stampMismatch", "the desk reported a rev or project id with characters that cannot be stamped; nothing was written");
  const raw = await fs.read(desk.stampPath);
  const stamp = raw ? parseStamp(raw.toString("utf8")) : null;
  const localBytes = await fs.read(desk.appliedPath(file));
  const fileSha256 = localBytes ? sha256Hex(localBytes) : null;
  const stampSha = stamp ? stampShaFor(stamp, desk.appliedPath(file)) : null;
  const base = { deskRev: d.rev, deskSha256: d.fileSha256, fileSha256, stampSha256: stampSha, stampRev: stamp?.rev ?? null, projectId: d.projectId };
  if (d.fileSha256 === null) return { ...base, syncState: "noFile" };
  if (stampSha !== null && fileSha256 !== null && fileSha256 !== stampSha) return { ...base, syncState: "localEdit" };
  if (stamp && stamp.projectId === d.projectId && stampSha === d.fileSha256 && (release === undefined || stamp.release === release)) return { ...base, syncState: "inSync" };
  return { ...base, syncState: "drifted" };
}

/** The desk's current bytes for one file, checked against the status hash. */
async function fetchDeskFile(desk: DeskClient, file: string, expectSha: string): Promise<Buffer> {
  const data = await desk.exportFile(file);
  if (data.length === 0) throw new Refusal("emptyExport", "the desk returned an empty file; nothing was written");
  if (sha256Hex(data) !== expectSha) throw new Refusal("stampMismatch", "the exported file does not match the sha256 the desk reported (desk moved during the pull); retry");
  return data;
}

/** One file of a pull. action: pulled = written on the branch; inSync and noFile = left alone. */
export interface PullFile {
  file: string;
  applied: string;
  action: "pulled" | "inSync" | "noFile";
  sha256: string | null;
}

/** INK-R08. noop true when every file is in sync or absent on the desk (reason says which). `sha256` is the first pulled file's, kept for single-file callers; `files` has them all. */
export interface PullResult {
  noop: boolean;
  dryRun: boolean;
  reason?: "inSync" | "noFile";
  branch: string | null;
  prUrl: string | null;
  commitSha: string | null;
  rev: string | null;
  sha256: string | null;
  files: PullFile[];
  /** INK-R37: the release the stamp now names (a release pull only). */
  release?: string;
  /** INK-R37: the desk sharing ticket file was written to disk, never staged or committed (or would be, on a dry run). Never its text. */
  ticketFile?: boolean;
}

async function git(run: Runner, cmd: "git" | "gh", args: string[]): Promise<string> {
  try {
    return await run(cmd, args);
  } catch (e) {
    // INK-R17: git and gh echo remote URLs and headers on failure; no credential-shaped text leaves here.
    const first = scrub((e instanceof Error ? e.message : "failed").split("\n")[0]!).slice(0, 300);
    throw new Refusal("gitFailed", `${cmd} ${args[0] ?? ""} failed: ${first}`);
  }
}

/** INK-R20: a repo path as a literal git pathspec, so a name such as `*.sysml` or `:(top)x` is never read as a glob or magic. */
const literal = (p: string): string => `:(literal)${p}`;

/** Desk paths a --all pull leaves out: proposals/ are the desk's staged work, not applied files (INK-R08). */
export const isProposalPath = (f: string): boolean => f === "proposals" || f.startsWith("proposals/");

/** The desk files a pull was asked for: `file` and `files`, plus every desk file with `all` (minus proposals/). De-duplicated, in order. */
async function wantedFiles(desk: DeskClient, opts: PullOpts): Promise<string[]> {
  const asked = [...(opts.file ? [opts.file] : []), ...(opts.files ?? [])];
  const names = opts.all ? [...asked, ...(await desk.listFiles()).filter((f) => !isProposalPath(f))] : asked;
  if (names.length === 0) throw new Refusal("usage", "name the desk files to pull, or pass --all");
  const uniq = [...new Set(names)];
  for (const f of uniq) {
    assertSafeFile(f);
    if (/\s/.test(f)) throw new Refusal("usage", `${f}: a desk path with whitespace cannot be stamped`);
  }
  return uniq;
}

/**
 * INK-R08, R09, R13, R20, R21, R31, R33. Several files of one desk rev go onto one branch desk-pull/<rev> and one commit.
 * No-op when every file is in sync; otherwise write exactly the changed applied files and the stamp, commit only those
 * paths, push the new branch and open a PR with the customer's own gh. Never merges, never pushes the default branch,
 * never forces. A re-run on the same rev is a no-op while its branch is checked out; from another branch, with the
 * desk-pull/<rev> branch already there, it refuses with a clear message and writes nothing.
 */
export async function pull(desk: DeskClient, fs: ClientFs, run: Runner, opts: PullOpts): Promise<PullResult> {
  const release = opts.release === undefined ? undefined : cleanRelease(opts.release);
  const title = opts.title === undefined ? undefined : cleanTitle(opts.title);
  const names = await wantedFiles(desk, opts);
  const dryRun = opts.dryRun === true;
  const empty = { noop: true, dryRun, branch: null, prUrl: null, commitSha: null, rev: null, sha256: null };
  if ((await git(run, "git", ["status", "--porcelain"])) !== "") {
    throw new Refusal("dirtyTree", "the working tree has uncommitted changes; commit or stash them first. Nothing was written");
  }
  const sts = [];
  for (const f of names) sts.push({ f, st: await deskStatus(desk, fs, f, release) });
  const edited = sts.filter((x) => x.st.syncState === "localEdit");
  if (edited.length > 0) {
    throw new Refusal("localEditPresent", `${edited.map((x) => desk.appliedPath(x.f)).join(", ")} differ${edited.length === 1 ? "s" : ""} from the stamp; commit or revert your edit first. Nothing was written`);
  }
  const files: PullFile[] = sts.map(({ f, st }) => ({
    file: f,
    applied: desk.appliedPath(f),
    action: st.syncState === "drifted" ? "pulled" : st.syncState === "noFile" ? "noFile" : "inSync",
    sha256: st.syncState === "drifted" ? st.deskSha256 : st.syncState === "inSync" ? st.stampSha256 : null,
  }));
  const todo = sts.filter((x) => x.st.syncState === "drifted");
  if (todo.length === 0) {
    const inSync = sts.find((x) => x.st.syncState === "inSync");
    return inSync ? { ...empty, reason: "inSync", rev: inSync.st.stampRev, sha256: inSync.st.stampSha256, files } : { ...empty, reason: "noFile", files };
  }
  const deskRev = todo[0]!.st.deskRev!;
  if (sts.some((x) => x.st.deskRev !== deskRev)) throw new Refusal("stampMismatch", "the desk moved to another rev during the pull; retry");
  const projectId = todo[0]!.st.projectId!;
  const data = new Map<string, Buffer>();
  for (const { f, st } of todo) data.set(f, await fetchDeskFile(desk, f, st.deskSha256!));
  const branch = `desk-pull/${deskRev.slice(0, 12)}`;
  if ((await run("git", ["branch", "--list", branch]).catch(() => "")) !== "") {
    throw new Refusal("gitFailed", `branch ${branch} already exists (an earlier pull of this desk rev). Check it out, or delete it if you do not need it, then run the pull again. Nothing was written`);
  }
  const first = todo[0]!;
  const sha256 = sha256Hex(data.get(first.f)!);
  // INK-R37: the desk sharing ticket file, when the export carries one and the repo's copy differs.
  const access = desk.deskAccess ? await desk.deskAccess() : null;
  if (access) assertSafeFile(access.path);
  const accessLocal = access ? await fs.read(access.path) : null;
  const ticket = access && !(accessLocal && accessLocal.equals(access.data)) ? access : null;
  const extra = release ? { release } : {};
  if (dryRun) return { noop: false, dryRun, branch, prUrl: null, commitSha: null, rev: deskRev, sha256, files, ...extra, ...(ticket ? { ticketFile: true } : {}) };
  // Stamp: every file this run covers (pulled or already in sync) plus entries already there for other files of the same project.
  const old = await fs.read(desk.stampPath);
  const oldStamp = old ? parseStamp(old.toString("utf8")) : null;
  const covered = new Set(files.filter((x) => x.action !== "noFile").map((x) => x.applied));
  const kept: StampFile[] = oldStamp && oldStamp.projectId === projectId ? oldStamp.files.filter((x) => !covered.has(x.path)) : [];
  const stampFiles: StampFile[] = [...kept, ...files.filter((x) => x.sha256 && x.action !== "noFile").map((x) => ({ path: x.applied, sha256: x.sha256! }))];
  const paths = todo.map((x) => desk.appliedPath(x.f));
  const label = release ? `release ${release}` : todo.length === 1 ? first.f : `${todo.length} files`;
  const stamp: DeskStamp = { projectId, rev: deskRev, files: stampFiles, desk: desk.id, stampVersion: 2, ...extra };
  const specs = [...paths, desk.stampPath].map(literal);
  const original = await currentRef(run);
  let pushed = false;
  try {
    await git(run, "git", ["checkout", "-b", branch]);
    for (const { f } of todo) await fs.write(desk.appliedPath(f), data.get(f)!);
    await fs.write(desk.stampPath, formatStamp(stamp));
    // Literal pathspecs after `--` (INK-R20): a path is never read as a glob, and `-f` is only for the named ticket file
    // (`.sysmledge/` is often gitignored).
    await git(run, "git", ["add", "--", ...specs]);
    // Pathspec after `--`: commit only these files and the stamp, never anything else the user already staged.
    await git(run, "git", ["commit", "-m", `${desk.id}: pull ${label} from the desk at ${deskRev.slice(0, 12)}`, "--", ...specs]);
    // INK-R37: the sharing ticket is a credential. It is written to disk only after the commit and never staged, so it
    // never reaches git history or the PR; keep `.sysmledge/` in .gitignore.
    if (ticket) await fs.write(ticket.path, ticket.data);
    const commitSha = (await git(run, "git", ["rev-parse", "HEAD"])) || null;
    let prUrl: string | null = null;
    if (opts.openPr !== false) {
      await git(run, "git", ["push", "-u", "origin", branch]);
      pushed = true;
      const list = files.filter((x) => x.action === "pulled").map((x) => `${x.file} ${x.sha256}`).join("; ");
      const body = `Applied files synced from the desk. rev ${deskRev}. ${list}.${release ? ` Release ${release}.` : ""} Review and merge by hand.`;
      const args = ["pr", "create", "--title", title ?? `Pull ${label} from the desk at ${deskRev.slice(0, 12)}`, "--body", body, "--head", branch];
      if (opts.base) args.push("--base", opts.base);
      prUrl = (await git(run, "gh", args)) || null;
    }
    return { noop: false, dryRun, branch, prUrl, commitSha, rev: deskRev, sha256, files, ...extra, ...(ticket ? { ticketFile: true } : {}) };
  } catch (e) {
    // INK-R31: a pull that fails leaves the user on their own branch with a clean tree and no desk-pull branch,
    // unless the branch was already pushed (then it stays, and the message says so).
    if (pushed) {
      if (e instanceof Refusal) throw new Refusal(e.code, `${e.message}. Branch ${branch} was pushed; open the PR by hand. The local branch was kept`);
      throw e;
    }
    await rollback(run, original, branch, [...paths, desk.stampPath, ...(ticket ? [ticket.path] : [])]);
    throw e;
  }
}

/** The branch the user is on, or the commit when detached; null when git cannot say. */
async function currentRef(run: Runner): Promise<string | null> {
  try {
    const b = await run("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (b && b !== "HEAD") return b;
    return (await run("git", ["rev-parse", "HEAD"])) || null;
  } catch {
    return null;
  }
}

/** Best effort, each step on its own: back to the user's ref, written files removed, the new local branch deleted. */
async function rollback(run: Runner, original: string | null, branch: string, paths: string[]): Promise<void> {
  const step = async (cmd: "git", args: string[]) => void (await run(cmd, args).catch(() => ""));
  if (original) await step("git", ["checkout", "-f", original, "--"]);
  // Files the pull created and never committed on the user's ref (tracked files were restored by the checkout).
  await step("git", ["clean", "-f", "--", ...paths.map(literal)]);
  await step("git", ["branch", "-D", branch]);
}

/** INK-R10. `sha256` is the checked file's (the first one when several were checked); `checked` lists every file checked. */
export type StampVerifyResult =
  | { ok: true; rev: string; sha256: string; checked: string[] }
  | { ok: false; code: "stampMismatch" | "usage"; reason: "noStamp" | "noFile" | "drift"; message: string };

/**
 * Local only: each applied file's sha256 equals the stamp's entry for it. Needs no key and no network.
 * With no `applied` it checks every file the stamp lists (a legacy single-file stamp then needs the file named: usage).
 */
export async function stampVerify(fs: ClientFs, applied: string | string[] | undefined, stampPath: string): Promise<StampVerifyResult> {
  const raw = await fs.read(stampPath);
  const stamp = raw ? parseStamp(raw.toString("utf8")) : null;
  if (!stamp) return { ok: false, code: "stampMismatch", reason: "noStamp", message: `no complete stamp at ${stampPath}` };
  const asked = applied === undefined ? [] : Array.isArray(applied) ? applied : [applied];
  const paths = asked.length > 0 ? asked : stamp.files.map((f) => f.path);
  if (paths.length === 0) return { ok: false, code: "usage", reason: "noStamp", message: `${stampPath} is a single-file stamp; name the applied file to check` };
  let first = "";
  for (const path of paths) {
    const want = stampShaFor(stamp, path);
    if (want === null) return { ok: false, code: "stampMismatch", reason: "drift", message: `DRIFT: ${path} is not listed in the stamp ${stampPath} (rev ${stamp.rev})` };
    const data = await fs.read(path);
    if (!data) return { ok: false, code: "stampMismatch", reason: "noFile", message: `${path} does not exist` };
    const actual = sha256Hex(data);
    if (actual !== want) return { ok: false, code: "stampMismatch", reason: "drift", message: `DRIFT: ${path} sha256 ${actual} != stamp ${want} (rev ${stamp.rev})` };
    first ||= actual;
  }
  return { ok: true, rev: stamp.rev, sha256: first, checked: paths };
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
