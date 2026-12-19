/** Refusal codes (INK-R27, RefusalCode in interfaces-inkmiragian.sysml). */
export const REFUSAL_CODES = [
  "notLoggedIn", "tokenExpired", "entitlementDenied", "dirtyTree", "localEditPresent", "emptyExport", "insecureUrl",
  "noSuchDesk", "notReadOnly", "usage", "adapterStub", "gitFailed", "stampMismatch", "noKeychain",
] as const;
export type RefusalCode = (typeof REFUSAL_CODES)[number];

/** A refusal: nothing was written (INK-R31). Surfaces render it as compact JSON {ok:false, code, message}. */
export class Refusal extends Error {
  constructor(
    readonly code: RefusalCode,
    message: string,
  ) {
    super(message);
    this.name = "Refusal";
  }
}

const SECRET_SHAPE = /\b(ghp_|gho_|ghs_|ghu_|github_pat_|glpat-|atb_|se_live_|sk-)[A-Za-z0-9_-]{8,}/g;

/** Replaces every given secret in a text (INK-R17: no token in replies, logs or error text). */
export function scrub(text: string, secrets: Iterable<string | null | undefined> = []): string {
  let s = text;
  for (const x of secrets) if (x && x.length >= 6) s = s.split(x).join("[redacted]");
  return s.replace(SECRET_SHAPE, "[redacted]");
}

/** Compact JSON body for a refusal or failure. */
export function errorBody(e: unknown, secrets: Iterable<string | null | undefined> = []): { ok: false; code: string; message: string } {
  const message = scrub(e instanceof Error ? e.message : "failed", secrets);
  return { ok: false, code: e instanceof Refusal ? e.code : "error", message };
}
