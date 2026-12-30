import { Refusal as PackageRefusal } from "schematic-digest";

/** Refusal codes (INK-R27, RefusalCode in interfaces-inkmiragian.sysml). */
export const REFUSAL_CODES = [
  "notLoggedIn", "tokenExpired", "entitlementDenied", "dirtyTree", "localEditPresent", "emptyExport", "insecureUrl",
  "noSuchDesk", "notReadOnly", "usage", "adapterStub", "gitFailed", "stampMismatch", "noKeychain", "invalidArguments",
  "notXml", "sessionRequired", "schemaMissing", "memnetUnavailable", "nonLoopbackHost", // INK-R48, INK-R49
  "graphExceedsCap", "memnetNotFound", "memnetNotRunning", // INK-R55, INK-R58
  "solidcraftNotFound", "unpinnedSolidcraft", "unknownFormatVersion", "solidcraftFailed", "urdfNotPrimary", // INK-R79, INK-R82
  "unauthenticatedEndpoint", "nonTailnetRemoteHost", // INK-R83
  "staleDeskBase", "concurrentDeskConflict", "saveForbidden", // INK-R84, INK-R85
  "pcbcraftNotFound", "unpinnedPcbcraft", "unsupportedFormat", "pcbcraftFailed", "sourceChanged", // INK-R87, INK-R88, INK-R89
  "docKeyConflict", "pendingProposalConflict", "forwardUpdateNotSaved", // INK-R91, INK-R92, INK-R95
  "graphSourceMissing", "stampMissing", "legacyStamp", "stalePull", "deskRevMoved", "graphRevUnknown", // INK-R102, INK-R108
  "nodeNotFound", "unsupportedView", "unknownKindFilter", "viewOutputExists", // INK-R101, INK-R105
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

/** INK-R68: a refusal envelope from Atelier. Its texts are scrubbed by the adapter before they get here. */
export class AtelierError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly reason?: string,
    readonly nextAction?: string,
  ) {
    super(message);
    this.name = "AtelierError";
  }
}

const SECRET_SHAPE = /\b(ghp_|gho_|ghs_|ghu_|github_pat_|glpat-|atb_|ato_|atc_|atk_|se_live_|sk-)[A-Za-z0-9_-]{8,}/g;

/** `Bearer <token>`, `Authorization: <anything to line end>` and `user:password@` in a URL (git and gh echo these on failure). */
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi;
const AUTH_HEADER = /\b(authorization|x-access-token|private-token)\s*[:=]\s*[^\r\n",}]+/gi;
const URL_USERINFO = /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi;

/** Replaces every given secret in a text (INK-R17: no token in replies, logs or error text). */
export function scrub(text: string, secrets: Iterable<string | null | undefined> = []): string {
  let s = text;
  for (const x of secrets) if (x && x.length >= 6) s = s.split(x).join("[redacted]");
  return s.replace(SECRET_SHAPE, "[redacted]").replace(AUTH_HEADER, "$1: [redacted]").replace(BEARER, "$1 [redacted]").replace(URL_USERINFO, "$1[redacted]@");
}

/** Compact JSON body for a refusal or failure. */
export function errorBody(e: unknown, secrets: Iterable<string | null | undefined> = []): { ok: false; code: string; message: string; reason?: string; nextAction?: string; detail?: string; supportedKinds?: readonly string[] } {
  const held = [...secrets];
  const message = scrub(e instanceof Error ? e.message : "failed", held);
  if (e instanceof AtelierError) {
    const extra = {
      ...(e.reason !== undefined ? { reason: scrub(e.reason, held) } : {}),
      ...(e.nextAction !== undefined ? { nextAction: scrub(e.nextAction, held) } : {}),
    };
    return { ok: false, code: scrub(e.code, held), message, ...extra };
  }
  // INK-R105: a graph view refusal also carries its detail and, for an unknown view, the supported kinds.
  if (e instanceof Refusal && "supportedKinds" in e) {
    const kinds = e.supportedKinds as readonly string[];
    return { ok: false, code: e.code, message, detail: message, ...(kinds.length ? { supportedKinds: kinds } : {}) };
  }
  // INK-R58: a refusal of the schematic-digest package keeps its own code.
  return { ok: false, code: e instanceof Refusal || e instanceof PackageRefusal ? e.code : "error", message };
}
