/**
 * report_feedback and `systemiragian feedback` (INK-R128 to INK-R132): one redacted sentence, sent over HTTPS to
 * systemiragian's own feedback server with the account credential in the Authorization header. Nothing is stored or
 * logged here (INK-R134, INK-R138). The redaction is self-contained: it also reads JSON-escaped and percent-encoded text.
 */
import { accountCredential, storedSecrets, type AccountDeps } from "./account.js";
import { assertSafeUrl } from "./config.js";

/** The full URL of the feedback endpoint. There is no default: unset means nothing is sent. */
export const FEEDBACK_URL_ENV = "SYSTEMIRAGIAN_FEEDBACK_URL";
export const SENTENCE_LIMIT = 280;
/** Bound of the caller's input (INK-R38); anything up to it is redacted first and then cut to SENTENCE_LIMIT. */
export const INPUT_LIMIT = 65536;
export const MARKER = "[redacted]";
const REPLY_LIMIT = 1000;
const MAX_DECODES = 8;

/** A text decoded from the sentence; character i came from sentence[from[i], to[i]). */
interface Layer {
  text: string;
  from: number[];
  to: number[];
}
type Span = [number, number];

const ESCAPE = /\\u([0-9a-fA-F]{4})|\\x([0-9a-fA-F]{2})|\\([nrtbf])|\\([^A-Za-z0-9\s])|((?:%[0-9a-fA-F]{2})+)/g;
const CONTROL: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" };

/** One round of JSON-style unescaping and percent-decoding; null when nothing is left to decode. */
function decode(layer: Layer): Layer | null {
  const out: Layer = { text: "", from: [], to: [] };
  let done = 0;
  let changed = false;
  const copy = (end: number): void => {
    for (; done < end; done++) {
      out.text += layer.text[done];
      out.from.push(layer.from[done]!);
      out.to.push(layer.to[done]!);
    }
  };
  /** `chars` replaces text[start, end). */
  const put = (chars: string, start: number, end: number): void => {
    for (let i = 0; i < chars.length; i++) {
      out.text += chars[i];
      out.from.push(layer.from[start]!);
      out.to.push(layer.to[end - 1]!);
    }
    done = end;
    changed = true;
  };
  for (const m of layer.text.matchAll(ESCAPE)) {
    const [whole, u, x, control, literal, percent] = m;
    copy(m.index);
    if (percent === undefined) {
      const hex = u ?? x;
      put(hex !== undefined ? String.fromCharCode(parseInt(hex, 16)) : control !== undefined ? CONTROL[control]! : literal!, m.index, m.index + whole.length);
      continue;
    }
    const bytes = percent.match(/[0-9a-fA-F]{2}/g)!.map((h) => parseInt(h, 16));
    for (let i = 0; i < bytes.length; ) {
      const b = bytes[i]!;
      const n = b < 0x80 ? 1 : b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : 2;
      // An invalid UTF-8 sequence becomes one replacement character per byte; the ASCII around it still decodes.
      const ch = Buffer.from(bytes.slice(i, i + n)).toString("utf8");
      const used = ch.includes("\ufffd") ? 1 : n;
      put(used === n ? ch : "\ufffd", m.index + i * 3, m.index + (i + used) * 3);
      i += used;
    }
  }
  if (!changed) return null;
  copy(layer.text.length);
  return out;
}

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

function exactSpans(text: string, secrets: readonly string[]): Span[] {
  const spans: Span[] = [];
  for (const s of secrets) for (let i = text.indexOf(s); i >= 0; i = text.indexOf(s, i + 1)) spans.push([i, i + s.length]);
  return spans;
}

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

/** Finds in every decoding of `text` and replaces the matching ranges of `text` itself. */
function redactWith(text: string, find: (decoded: string) => Span[]): string {
  let layer: Layer | null = { text, from: Array.from({ length: text.length }, (_, i) => i), to: Array.from({ length: text.length }, (_, i) => i + 1) };
  const spans: Span[] = [];
  for (let round = 0; layer; round++) {
    // Encoded deeper than we read: none of it can be trusted.
    if (round > MAX_DECODES) return MARKER;
    for (const [s, e] of find(layer.text)) spans.push([layer.from[s]!, layer.to[e - 1]!]);
    layer = decode(layer);
  }
  spans.sort((a, b) => a[0] - b[0]);
  let out = "";
  let done = 0;
  for (let i = 0; i < spans.length; ) {
    const start = spans[i]![0];
    let end = spans[i]![1];
    for (i++; i < spans.length && spans[i]![0] <= end; i++) end = Math.max(end, spans[i]![1]);
    out += text.slice(done, start) + MARKER;
    done = end;
  }
  return out + text.slice(done);
}

const usable = (secrets: Iterable<string>): string[] => [...new Set([...secrets].map((s) => s.trim()).filter((s) => s.length >= 4))];

/** INK-R131: every key, token, ticket, Authorization value, URL credential and stored credential becomes MARKER. */
export function redactSentence(text: string, secrets: Iterable<string> = []): string {
  const held = usable(secrets);
  return redactWith(text, (t) => [...exactSpans(t, held), ...patternSpans(t)]);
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
    if (typeof text !== "string" || !text.trim() || text.length > REPLY_LIMIT) return notSent("the feedback server gave no readable reply");
    // INK-R132: unchanged, except that it stays one line and never repeats a stored credential.
    return { sent: true, exit: 0, text: redactWith(text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " "), (t) => exactSpans(t, held)) };
  } catch {
    return notSent("the feedback server could not be reached or its reply could not be read");
  }
}
