import type { DeskClient } from "./core.js";
import { Refusal, scrub } from "./errors.js";

/**
 * INK-R11, R12, R17, R21. desk_call: relay one allowlisted read-only call to an online desk's MCP tool through
 * the adapter. The agent supplies tool and args; the adapter transport adds the credential. Never send repo
 * URLs, branches or git details to a desk, and never put a key in tool input or output.
 */
const BLOCKED_WORDS = new Set(["repo", "repository", "repos", "branch", "remote", "git", "github", "gitlab", "token", "secret", "password", "passwd", "credential", "credentials", "authorization", "auth", "apikey", "deskkey", "key", "ssh", "pat", "commit"]);
/** Splits camelCase / snake / kebab names into lower-case words ("repoUrl" -> repo, url). */
const BLOCKED_SUBSTRINGS = ["repo", "branch", "git", "token", "secret", "passw", "credential", "authoriz", "apikey", "deskkey", "bearer", "jwt", "cookie", "ssh", "commit"];
const blockedName = (k: string): boolean =>
  k.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).some((w) => BLOCKED_WORDS.has(w)) ||
  BLOCKED_SUBSTRINGS.some((s) => k.toLowerCase().replace(/[^a-z0-9]/g, "").includes(s));
const GIT_URL = /(github\.com|gitlab\.com|bitbucket\.org|git@[\w.-]+:|\.git\b|ssh:\/\/|git:\/\/)/i;
const SECRET_VALUE = /\b(ghp_|gho_|ghs_|ghu_|github_pat_|glpat-|atb_|se_live_|sk-)[A-Za-z0-9_-]{8,}/;

function scan(v: unknown, path: string): void {
  if (typeof v === "string") {
    if (GIT_URL.test(v) || SECRET_VALUE.test(v)) throw new Refusal("usage", `${path || "input"} looks like a repo URL or a credential; a desk never gets repo or git details`);
  } else if (Array.isArray(v)) v.forEach((x, i) => scan(x, `${path}[${i}]`));
  else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      if (blockedName(k)) throw new Refusal("usage", `argument name "${k}" is not sent to a desk (repo, branch, git and key fields are blocked)`);
      scan(x, path ? `${path}.${k}` : k);
    }
  }
}

/** Throws a usage Refusal when the arguments carry repo, branch, git or key material. */
export function assertRelayInput(args: Record<string, unknown>): void {
  scan(args, "");
}

/** Replaces any held secret (and key-shaped strings) in a reply (INK-R17). */
export function redact(v: unknown, secrets: Iterable<string | null | undefined>): unknown {
  return JSON.parse(scrub(JSON.stringify(v ?? null), secrets)) as unknown;
}

/**
 * INK-R11, R38. Everything desk_call checks without a desk: stub adapter, tool name, allowlist, and the arguments. Run
 * before the connection is opened, so a refused call never reaches the desk or its credential.
 */
export function assertRelayAllowed(adapter: string, readOnlyCalls: readonly string[], tool: string, args: Record<string, unknown>): void {
  if (adapter !== "sysmledge" && readOnlyCalls.length === 0) throw new Refusal("adapterStub", `the ${adapter} adapter is an interface stub in v1`);
  if (!/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(tool)) throw new Refusal("usage", "tool name is not valid");
  if (!readOnlyCalls.includes(tool)) throw new Refusal("notReadOnly", `"${tool}" is not on the ${adapter} read-only allowlist (${readOnlyCalls.join(", ")})`);
  assertRelayInput(args);
}

export async function relayCall(desk: DeskClient, secrets: string[], tool: string, args: Record<string, unknown>): Promise<unknown> {
  assertRelayAllowed(desk.id, desk.readOnlyCalls, tool, args);
  return redact(await desk.callTool(tool, args), secrets);
}
