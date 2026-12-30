/**
 * report_feedback and `systemiragian feedback` (INK-R128 to INK-R132): one redacted sentence, sent over HTTPS to
 * systemiragian's own feedback server with the account credential in the Authorization header. Nothing is stored or
 * logged here (INK-R134, INK-R138). Shared redaction also reads JSON-escaped and percent-encoded text.
 */
import { accountCredential, storedSecrets, type AccountDeps } from "./account.js";
import { assertSafeUrl } from "./config.js";
import { redactEncoded, type RedactSpan as Span } from "./redact.js";

/** The full URL of the feedback endpoint. There is no default: unset means nothing is sent. */
export const FEEDBACK_URL_ENV = "SYSTEMIRAGIAN_FEEDBACK_URL";
export const SENTENCE_LIMIT = 280;
/** Bound of the caller's input (INK-R38); anything up to it is redacted first and then cut to SENTENCE_LIMIT. */
export const INPUT_LIMIT = 65536;
export const MARKER = "[redacted]";
const REPLY_LIMIT = 1000;

/** Each pattern is (kept)(secret): only the second group is replaced. `only` narrows loose patterns. */
const PATTERNS: Array<{ re: RegExp; only?: (secret: string) => boolean }> = [
  // Known key prefixes. Not after a letter or digit, so "parse_test_results" stays.
  { re: /(^|[^A-Za-z0-9])((?:gh[pousr]_|github_pat_|glpat-|atb_|ato_|atc_|atk_|se_live_|se_test_|xox[abprs]-)[A-Za-z0-9_.-]{6,})/g },
  { re: /(^|[^A-Za-z0-9])(sk-[A-Za-z0-9_-]{8,})/g },
  { re: /()(npm_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})/g },
  // JSON web tokens; one start per run keeps this linear.
  { re: /(^|[^A-Za-z0-9_-])(eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]*)*)/g },
  // Authorization header values, to the end of the line.
  { re: /((?:authorization|x-access-token|private-token|x-api-key)["']?\s*[:=]\s*)([^\r\n}]+)/gi },
  // Bearer and Basic values; an ordinary word ("Bearer authentication") is left alone.
  { re: /((?:Bearer|Basic)(?:\s|\+)+)([A-Za-z0-9._~+/=-]{8,})/gi, only: (s) => s.length >= 20 || !/^[A-Za-z][a-z]*\.?$/.test(s) },
  // URL credentials: user info before the @, also with / # or @ in the password, and scheme-less user:password@host.
  // The lengths are bounded so that no input makes the matching quadratic.
  { re: /(\/\/)([^\s/?#]+)(?=@)/g },
  { re: /(\/\/)([^\s/:@]+:(?!\d{1,5}(?:[/?#\s]|$))\S{1,512})(?=@)/g },
  { re: /(^|[\s("\x27`<[=])([A-Za-z0-9._-]{1,128}:[^\s@/]{1,256})(?=@[A-Za-z0-9[])/g },
  // Named values. A quoted value is replaced whole; key=... and label: ... need no digit.
  { re: /((?:token|secret|password|passwd|pwd|ticket|signature|key)["\x27]?\s*[:=]\s*")((?:\\.|[^"\\\r\n]){4,})(?=")/gi },
  { re: /((?:token|secret|password|passwd|pwd|ticket|signature|key)["\x27]?\s*[:=]\s*\x27)([^\x27\r\n]{4,})(?=\x27)/gi },
  { re: /((?:token|secret|password|passwd|pwd|ticket|signature|sig|key)["\x27]?\s*=\s*["\x27]?)([^\s&"\x27,;]{4,})/gi },
  { re: /((?:token|secret|password|passwd|pwd|ticket|key):\s*)([^\s,;"\x27]{8,})/gi },
  { re: /((?:password|passwd|pwd)(?::\s*|\s+is\s+))([^\s,;"\x27]{4,})/gi },
  { re: /((?:token|secret|ticket|key)(?:\s+:\s*|\s+(?:is\s+)?))((?=[^\s,;]{0,256}\d)[^\s,;]{8,})/gi },
  // Unprefixed keys and tickets: long hex, or long text mixing lower case, upper case and digits.
  { re: /()([0-9a-fA-F]{32,})/g },
  { re: /()([A-Za-z0-9_+=-]{24,})/g, only: (s) => /[a-z]/.test(s) && /[A-Z]/.test(s) && /\d/.test(s) },
];

function patternSpans(text: string): Span[] {
  const spans: Span[] = [];
  for (const { re, only } of PATTERNS) {
    for (const m of text.matchAll(re)) {
      const start = m.index + m[1]!.length;
      if (!only || only(m[2]!)) spans.push([start, start + m[2]!.length]);
    }
  }
  return spans;
}

const usable = (secrets: Iterable<string>): string[] => [...new Set([...secrets].map((s) => s.trim()).filter((s) => s.length >= 4))];

/** INK-R131: every key, token, ticket, Authorization value, URL credential and stored credential becomes MARKER. */
export function redactSentence(text: string, secrets: Iterable<string> = []): string {
  const held = usable(secrets);
  return redactEncoded(text, held, patternSpans);
}

export interface FeedbackDeps {
  env: NodeJS.ProcessEnv;
  account: AccountDeps;
  /** Test seam; no tool input, flag or variable reaches it. */
  fetch?: typeof fetch;
}

/** `text` is the one reply line of both surfaces; `exit` is the CLI exit code (INK-R26). */
export interface FeedbackOutcome {
  sent: boolean;
  exit: 0 | 1 | 2;
  text: string;
}

export const notSent = (why: string, exit: 1 | 2 = 1): FeedbackOutcome => ({ sent: false, exit, text: `Not sent: ${why}; nothing was stored.` });
/** INK-R132: once a request has started, the server may have received it even without a readable reply. */
const uncertain = (why: string): FeedbackOutcome => ({ sent: false, exit: 1, text: `Delivery unconfirmed: ${why}; the sentence may have been received.` });
const SIGN_IN = "run: systemiragian auth login";

export async function reportFeedback(sentence: string, deps: FeedbackDeps): Promise<FeedbackOutcome> {
  const input = sentence.trim();
  if (!input) return notSent("the sentence is empty", 2);
  if (sentence.length > INPUT_LIMIT) return notSent(`the input is over ${INPUT_LIMIT} characters`, 2);
  const raw = deps.env[FEEDBACK_URL_ENV]?.trim();
  if (!raw) return notSent(`no feedback server is configured (set ${FEEDBACK_URL_ENV})`);
  let url: URL;
  try {
    url = assertSafeUrl(raw); // INK-R22, before any credential is read
  } catch {
    return notSent(`${FEEDBACK_URL_ENV} must be an https URL (plain http only for loopback) without a user name or password`);
  }
  // No error text below is repeated: it may quote a header, a URL or a credential (INK-R138).
  let bearer: string | null;
  let held: string[];
  try {
    const before = await storedSecrets(deps.account); // a refresh replaces tokens that may be in the sentence
    bearer = await accountCredential(deps.account);
    held = usable([...before, ...(await storedSecrets(deps.account))]);
  } catch {
    return notSent(`the account sign-in could not be used (${SIGN_IN})`);
  }
  if (!bearer) return notSent(`you are not signed in (${SIGN_IN})`);
  // Redact before cutting, so a secret across the limit cannot leave a part behind.
  const clean = Array.from(redactSentence(input, held)).slice(0, SENTENCE_LIMIT).join("");
  try {
    const r = await (deps.fetch ?? fetch)(url.href, {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ sentence: clean }),
      redirect: "manual", // the credential never follows a redirect
      signal: AbortSignal.timeout(15_000),
    });
    if (r.status === 401 || r.status === 403) return notSent(`the feedback server refused the account sign-in (${SIGN_IN})`);
    if (r.status !== 200) return notSent(`the feedback server answered ${r.status}`);
    const { text } = (await r.json()) as { text?: unknown };
    if (typeof text !== "string" || !text.trim() || text.length > REPLY_LIMIT) return uncertain("the feedback server gave no readable reply");
    // INK-R132: unchanged, except that it stays one line and never repeats a stored credential.
    return { sent: true, exit: 0, text: redactEncoded(text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " "), held) };
  } catch (e) {
    if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) return uncertain("the feedback server timed out");
    return uncertain("the feedback server connection failed or its reply could not be read");
  }
}
