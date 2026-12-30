import { assertDeskName, assertSafeUrl, currentSlug, DEFAULT_ACCOUNT_HOST, hostSlug, listProfiles, loadLegacyLinks, loadProfile, saveLegacyLink, saveProfile, setCurrent, type AccountProfile, type DeskLink } from "./config.js";
import { ATELIER_KEY_NAME, ATELIER_TICKET_NAME } from "./adapters/atelier.js";
import { DATUMLEAF_FACE_URL } from "./adapters/datumleaf.js";
import { Refusal } from "./errors.js";
import type { SecretStore } from "./store.js";
import { rm } from "node:fs/promises";
import { join } from "node:path";

/**
 * Account sign-in (INK-R14 to R17, R29, R30). The account service (inkmirage-account) is live at account.inkmirage.xyz:
 * the endpoint paths below are the contract this client expects (docs/ACCOUNT-API.md) and are exercised against
 * a local stub in tests. The legacy per-desk key path (R30) works without the account service.
 */
export const CLIENT_ID = "inkmiragian";
export const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ status: number; json(): Promise<unknown> }>;

export interface AccountDeps {
  dir: string;
  store: SecretStore;
  fetch: FetchLike;
  sleep(ms: number): Promise<void>;
  now(): number;
  /** Prompts for the human (user code and URL). Goes to stderr in the CLI, never carries a token. */
  say(line: string): void;
}

interface Tokens {
  accessToken: string;
  refreshToken: string | null;
}

const form = (o: Record<string, string>): string => new URLSearchParams(o).toString();
const FORM = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };

async function post(d: AccountDeps, host: string, path: string, body: Record<string, string>): Promise<{ status: number; body: Record<string, unknown> }> {
  const r = await d.fetch(`${assertSafeUrl(host).origin}${path}`, { method: "POST", headers: FORM, body: form(body) });
  let b: Record<string, unknown> = {};
  try {
    b = (await r.json()) as Record<string, unknown>;
  } catch {
    /* empty body */
  }
  return { status: r.status, body: b };
}

const secretKey = (slug: string): string => `account:${slug}`;
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

async function readTokens(d: AccountDeps, slug: string): Promise<Tokens | null> {
  const raw = await d.store.get(secretKey(slug));
  if (!raw) return null;
  try {
    const t = JSON.parse(raw) as Partial<Tokens>;
    return t.accessToken ? { accessToken: t.accessToken, refreshToken: t.refreshToken ?? null } : null;
  } catch {
    return null;
  }
}

async function entitlements(d: AccountDeps, host: string, accessToken: string): Promise<{ account: string; desks: DeskLink[]; expiresAt: string | null }> {
  const r = await d.fetch(`${assertSafeUrl(host).origin}/v1/entitlements`, { headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" } });
  if (r.status === 401) throw new Refusal("tokenExpired", "the account rejected the token; run: systemiragian auth login");
  if (r.status === 403) throw new Refusal("entitlementDenied", "the account has no desk entitlement");
  if (r.status !== 200) throw new Refusal("notLoggedIn", `the account service answered ${r.status}`);
  const b = (await r.json()) as { account?: unknown; desks?: unknown; expiresAt?: unknown };
  const desks: DeskLink[] = [];
  for (const x of Array.isArray(b.desks) ? (b.desks as Array<Record<string, unknown>>) : []) {
    const desk = str(x.desk);
    const faceUrl = str(x.faceUrl);
    if (!desk || !faceUrl) continue;
    assertDeskName(desk);
    assertSafeUrl(faceUrl);
    desks.push({ desk, adapter: str(x.adapter) ?? "sysmledge", faceUrl, ...(str(x.projectId) ? { projectId: str(x.projectId)! } : {}) });
  }
  return { account: str(b.account) ?? "unknown", desks, expiresAt: str(b.expiresAt) };
}

async function persist(d: AccountDeps, host: string, t: Tokens, expiresInSec: number | null, expiresAtOverride?: string | null): Promise<AccountProfile> {
  const ent = await entitlements(d, host, t.accessToken);
  const expiresAt = expiresAtOverride ?? ent.expiresAt ?? new Date(d.now() + (expiresInSec ?? 3600) * 1000).toISOString();
  const profile: AccountProfile = { host: assertSafeUrl(host).origin, account: ent.account, expiresAt, desks: ent.desks };
  const slug = hostSlug(host);
  await d.store.set(secretKey(slug), JSON.stringify(t));
  await saveProfile(d.dir, profile);
  await setCurrent(d.dir, slug);
  return profile;
}

/** INK-R14: OAuth 2.0 device authorization (RFC 8628). Always needs a human browser approval. */
export async function login(d: AccountDeps, hostIn: string = DEFAULT_ACCOUNT_HOST): Promise<AccountProfile> {
  const host = assertSafeUrl(hostIn).origin;
  const da = await post(d, host, "/oauth/device_authorization", { client_id: CLIENT_ID, scope: "desks" });
  const deviceCode = str(da.body.device_code);
  const userCode = str(da.body.user_code);
  const uri = str(da.body.verification_uri);
  if (da.status !== 200 || !deviceCode || !userCode || !uri) throw new Refusal("notLoggedIn", `the account service did not start a device login (status ${da.status})`);
  d.say(`To sign in, open ${str(da.body.verification_uri_complete) ?? uri} and enter the code: ${userCode}`);
  let interval = Math.max(1, Number(da.body.interval) || 5) * 1000;
  const deadline = d.now() + (Number(da.body.expires_in) || 600) * 1000;
  while (d.now() < deadline) {
    await d.sleep(interval);
    const r = await post(d, host, "/oauth/token", { grant_type: DEVICE_GRANT, device_code: deviceCode, client_id: CLIENT_ID });
    if (r.status === 200) {
      const access = str(r.body.access_token);
      if (!access) throw new Refusal("notLoggedIn", "the account service returned no access token");
      return persist(d, host, { accessToken: access, refreshToken: str(r.body.refresh_token) }, Number(r.body.expires_in) || null);
    }
    const err = str(r.body.error);
    if (err === "authorization_pending") continue;
    if (err === "slow_down") {
      interval += 5000;
      continue;
    }
    if (err === "expired_token") throw new Refusal("tokenExpired", "the device code expired before approval; run login again");
    if (err === "access_denied") throw new Refusal("notLoggedIn", "the sign-in was denied in the browser");
    throw new Refusal("notLoggedIn", `the account service refused the sign-in (${err ?? r.status})`);
  }
  throw new Refusal("tokenExpired", "the device code expired before approval; run login again");
}

/** INK-R15: headless login with an account access token read from stdin by the CLI. Nothing is stored when it is rejected. */
export async function loginWithAccountToken(d: AccountDeps, hostIn: string, token: string): Promise<AccountProfile> {
  return persist(d, assertSafeUrl(hostIn).origin, { accessToken: token, refreshToken: null }, null);
}

/** INK-R30: a legacy per-desk key (e.g. SYSMLEDGE_KEY), stored like any token and never exposed. */
export async function loginWithDeskKey(d: AccountDeps, o: { desk: string; adapter: string; faceUrl: string; projectId?: string; key: string }): Promise<void> {
  assertDeskName(o.desk);
  assertSafeUrl(o.faceUrl);
  if (!o.key) throw new Refusal("usage", "the key is empty");
  await d.store.set(`desk:${o.desk}`, o.key);
  await saveLegacyLink(d.dir, { desk: o.desk, adapter: o.adapter, faceUrl: o.faceUrl, ...(o.projectId ? { projectId: o.projectId } : {}), legacy: true });
}

async function current(d: AccountDeps): Promise<{ slug: string; profile: AccountProfile; tokens: Tokens } | null> {
  const slug = await currentSlug(d.dir);
  if (!slug) return null;
  const profile = await loadProfile(d.dir, slug);
  const tokens = await readTokens(d, slug);
  return profile && tokens ? { slug, profile, tokens } : null;
}

/** INK-R15: renew the access token with the refresh token. */
export async function refresh(d: AccountDeps): Promise<AccountProfile> {
  const c = await current(d);
  if (!c) throw new Refusal("notLoggedIn", "not signed in; run: systemiragian auth login");
  if (!c.tokens.refreshToken) throw new Refusal("tokenExpired", "no refresh token (headless login); run: systemiragian auth login");
  const r = await post(d, c.profile.host, "/oauth/token", { grant_type: "refresh_token", refresh_token: c.tokens.refreshToken, client_id: CLIENT_ID });
  const access = str(r.body.access_token);
  if (r.status !== 200 || !access) throw new Refusal("tokenExpired", "the refresh token was rejected; run: systemiragian auth login");
  return persist(d, c.profile.host, { accessToken: access, refreshToken: str(r.body.refresh_token) ?? c.tokens.refreshToken }, Number(r.body.expires_in) || null);
}

/** INK-R15: revoke server side, then delete locally. Local deletion happens even when the server is unreachable. */
export async function logout(d: AccountDeps, desk?: string): Promise<{ revoked: boolean; removed: string }> {
  if (desk) {
    assertDeskName(desk);
    await d.store.delete(`desk:${desk}`);
    await rm(join(d.dir, "desks", `${desk}.json`), { force: true });
    return { revoked: false, removed: `desk:${desk}` };
  }
  const c = await current(d);
  if (!c) throw new Refusal("notLoggedIn", "not signed in");
  let revoked = true;
  for (const [tok, hint] of [[c.tokens.refreshToken, "refresh_token"], [c.tokens.accessToken, "access_token"]] as const) {
    if (!tok) continue;
    try {
      const r = await post(d, c.profile.host, "/oauth/revoke", { token: tok, token_type_hint: hint, client_id: CLIENT_ID });
      if (r.status !== 200) revoked = false;
    } catch {
      revoked = false;
    }
  }
  await d.store.delete(secretKey(c.slug));
  await rm(join(d.dir, "accounts", `${c.slug}.json`), { force: true });
  await setCurrent(d.dir, null);
  return { revoked, removed: c.slug };
}

/** INK-R15: account, reachable desks and expiry. Tries the live entitlement list, falls back to the stored one. */
export async function status(d: AccountDeps): Promise<{ signedIn: boolean; host?: string; account?: string; expiresAt?: string; expired?: boolean; desks: string[]; legacyDesks: string[]; live?: boolean }> {
  const legacyDesks = (await loadLegacyLinks(d.dir)).map((l) => l.desk);
  const c = await current(d);
  if (!c) return { signedIn: false, desks: [], legacyDesks };
  let desks = c.profile.desks.map((x) => x.desk);
  let live = false;
  try {
    desks = (await entitlements(d, c.profile.host, c.tokens.accessToken)).desks.map((x) => x.desk);
    live = true;
  } catch {
    /* offline or expired: show the stored list */
  }
  return { signedIn: true, host: c.profile.host, account: c.profile.account, expiresAt: c.profile.expiresAt, expired: Date.parse(c.profile.expiresAt) <= d.now(), desks, legacyDesks, live };
}

/** INK-R15: change the active account host among the signed-in ones. */
export async function switchAccount(d: AccountDeps, hostIn?: string): Promise<{ current: string; available: string[] }> {
  const available = await listProfiles(d.dir);
  if (!hostIn) return { current: (await currentSlug(d.dir)) ?? "", available };
  const slug = hostSlug(assertSafeUrl(hostIn).origin);
  if (!available.includes(slug)) throw new Refusal("notLoggedIn", `no sign-in for ${slug}; run: systemiragian auth login --host ${hostIn}`);
  await setCurrent(d.dir, slug);
  return { current: slug, available };
}

/** What the adapters need to call one desk: where, and the Bearer secret (held in memory only). */
export interface ResolvedDesk {
  link: DeskLink;
  bearer: string;
  kind: "account" | "legacy" | "builtin";
}

/** The desks the signed-in account may reach plus legacy links; safe to list (no secret). */
export async function knownDesks(d: AccountDeps): Promise<Array<{ link: DeskLink; kind: "account" | "legacy" | "builtin"; signedIn: boolean; entitled: boolean }>> {
  const out: Array<{ link: DeskLink; kind: "account" | "legacy" | "builtin"; signedIn: boolean; entitled: boolean }> = [];
  const c = await current(d);
  const slug = await currentSlug(d.dir);
  const profile = slug ? await loadProfile(d.dir, slug) : null;
  for (const l of profile?.desks ?? []) out.push({ link: l, kind: "account", signedIn: !!c, entitled: true });
  for (const l of await loadLegacyLinks(d.dir)) {
    if (!out.some((x) => x.link.desk === l.desk)) out.push({ link: l, kind: "legacy", signedIn: (await d.store.get(`desk:${l.desk}`)) !== null, entitled: true });
  }
  // INK-R40 builtinLink: Datumleaf is public, so it is reachable by name without a login, unless a desk of that name is already known.
  if (!out.some((x) => x.link.desk === "datumleaf")) out.push({ link: { desk: "datumleaf", adapter: "datumleaf", faceUrl: DATUMLEAF_FACE_URL }, kind: "builtin", signedIn: true, entitled: true });
  return out;
}

export async function resolveDesk(d: AccountDeps, name: string, opts: { forceRefresh?: boolean } = {}): Promise<ResolvedDesk> {
  const all = await knownDesks(d);
  const hit = all.find((x) => x.link.desk === name);
  const linked = all.filter((x) => x.kind !== "builtin");
  if (!hit) throw new Refusal(linked.length === 0 ? "notLoggedIn" : "noSuchDesk", linked.length === 0 ? "not signed in; run: systemiragian auth login" : `no linked desk "${name}"`);
  // INK-R40 noCredential: a Datumleaf desk gets no account token, desk key or credential, so none is read.
  if (hit.link.adapter === "datumleaf") return { link: hit.link, bearer: "", kind: hit.kind };
  if (hit.kind === "builtin") throw new Refusal("noSuchDesk", `no linked desk "${name}"`);
  if (hit.kind === "legacy") {
    const key = await d.store.get(`desk:${name}`);
    if (!key) throw new Refusal("notLoggedIn", `desk "${name}" has no stored key; run: systemiragian auth login --with-token --desk ${name}`);
    return { link: hit.link, bearer: key, kind: "legacy" };
  }
  let c = await current(d);
  if (!c) throw new Refusal("notLoggedIn", "not signed in; run: systemiragian auth login");
  if (opts.forceRefresh || Date.parse(c.profile.expiresAt) - 60_000 <= d.now()) {
    if (c.tokens.refreshToken) {
      await refresh(d);
      c = (await current(d))!;
    } else if (Date.parse(c.profile.expiresAt) <= d.now()) {
      throw new Refusal("tokenExpired", "the access token expired; run: systemiragian auth login");
    }
  }
  return { link: hit.link, bearer: c.tokens.accessToken, kind: "account" };
}

/** Every secret in play, for scrubbing error text (INK-R17). */
export async function heldSecrets(d: AccountDeps): Promise<string[]> {
  const out: string[] = [];
  const c = await current(d);
  if (c) out.push(c.tokens.accessToken, ...(c.tokens.refreshToken ? [c.tokens.refreshToken] : []));
  for (const l of await loadLegacyLinks(d.dir)) {
    const k = await d.store.get(`desk:${l.desk}`);
    if (k) out.push(k);
  }
  return out;
}

/** INK-R136: the access token of the current account, renewed when it is about to expire; null when not signed in. */
export async function accountCredential(d: AccountDeps): Promise<string | null> {
  let c = await current(d);
  if (c && Date.parse(c.profile.expiresAt) - 60_000 <= d.now()) {
    if (c.tokens.refreshToken) {
      await refresh(d);
      c = await current(d);
    } else if (Date.parse(c.profile.expiresAt) <= d.now()) return null;
  }
  return c?.tokens.accessToken ?? null;
}

/** INK-R131: every stored credential, of every signed-in account and linked desk, for exact-value redaction. */
export async function storedSecrets(d: AccountDeps): Promise<string[]> {
  const out: string[] = [];
  for (const slug of await listProfiles(d.dir)) {
    const t = await readTokens(d, slug);
    if (t) out.push(t.accessToken, ...(t.refreshToken ? [t.refreshToken] : []));
  }
  const desks = new Set([ATELIER_KEY_NAME, ATELIER_TICKET_NAME, ...(await loadLegacyLinks(d.dir)).map((l) => `desk:${l.desk}`)]);
  for (const name of desks) {
    const k = await d.store.get(name);
    if (k) out.push(k);
  }
  return out;
}
