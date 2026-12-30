import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Refusal } from "./errors.js";
import { defaultConfigDir, envVar, stderrSay, type Say } from "./rename.js";
import { writePrivate } from "./store.js";

/** ~/.config/systemiragian (dir 0700). Metadata only; secrets live in the SecretStore (INK-R16, INK-R115 to INK-R118). */
export function configDir(env: NodeJS.ProcessEnv = process.env, say: Say = stderrSay): string {
  return envVar(env, "CONFIG_DIR", say).value ?? defaultConfigDir(env, say);
}

export const DEFAULT_ACCOUNT_HOST = "https://account.inkmirage.xyz";

/** INK-R22: https only, except loopback (the Bearer token is sent to this URL). */
export function assertSafeUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Refusal("insecureUrl", "the URL is not a valid URL");
  }
  if (u.username || u.password) throw new Refusal("insecureUrl", "the URL must not carry a user name or password");
  if (u.protocol === "https:") return u;
  if (u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]")) return u;
  throw new Refusal("insecureUrl", "the URL must be https (plain http only for localhost or 127.0.0.1)");
}

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export function assertDeskName(name: string): void {
  if (!NAME_RE.test(name)) throw new Refusal("usage", "desk names use 1-32 chars of a-z 0-9 _ -");
}

/** One desk the account can reach, as the entitlement endpoint lists it (INK-R29). */
export interface DeskLink {
  desk: string;
  adapter: string;
  faceUrl: string;
  projectId?: string;
}

/** Account profile metadata (no token). One file per account host. */
export interface AccountProfile {
  host: string;
  account: string;
  /** ISO time the access token expires. */
  expiresAt: string;
  desks: DeskLink[];
}

/** A legacy per-desk link (INK-R30); its key is in the SecretStore under desk:<name>. */
export interface LegacyLink extends DeskLink {
  legacy: true;
}

export const hostSlug = (host: string): string => new URL(host).host.replace(/[^a-z0-9.-]/gi, "_").replace(/:/g, "_");

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return null;
  }
}

export const profilePath = (dir: string, slug: string): string => join(dir, "accounts", `${slug}.json`);

export async function saveProfile(dir: string, p: AccountProfile): Promise<void> {
  await writePrivate(join(dir, "accounts"), `${hostSlug(p.host)}.json`, JSON.stringify(p, null, 2) + "\n");
}
export const loadProfile = (dir: string, slug: string): Promise<AccountProfile | null> => readJson<AccountProfile>(profilePath(dir, slug));

export async function currentSlug(dir: string): Promise<string | null> {
  return (await readJson<{ current?: string }>(join(dir, "state.json")))?.current ?? null;
}
export async function setCurrent(dir: string, slug: string | null): Promise<void> {
  await writePrivate(dir, "state.json", JSON.stringify({ current: slug }) + "\n");
}

export async function listProfiles(dir: string): Promise<string[]> {
  try {
    return (await readdir(join(dir, "accounts"))).filter((n) => n.endsWith(".json")).map((n) => n.slice(0, -5)).sort();
  } catch {
    return [];
  }
}

export async function saveLegacyLink(dir: string, l: LegacyLink): Promise<void> {
  assertDeskName(l.desk);
  await writePrivate(join(dir, "desks"), `${l.desk}.json`, JSON.stringify(l, null, 2) + "\n");
}
export async function loadLegacyLinks(dir: string): Promise<LegacyLink[]> {
  let names: string[];
  try {
    names = (await readdir(join(dir, "desks"))).filter((n) => n.endsWith(".json")).sort();
  } catch {
    return [];
  }
  const out: LegacyLink[] = [];
  for (const n of names) {
    const l = await readJson<LegacyLink>(join(dir, "desks", n));
    if (l && l.faceUrl && l.adapter && NAME_RE.test(n.slice(0, -5))) out.push({ ...l, desk: n.slice(0, -5), legacy: true });
  }
  return out;
}
