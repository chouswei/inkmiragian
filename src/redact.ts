/**
 * INK-R127 (VER-92), shared with feedback (INK-R131, VER-96): removes a desk key from text a server sent, however the key is written there: literally, with
 * JSON escapes (`\"`, `\\`, `\/`, `\uXXXX`, also escaped again in nested JSON text), percent-encoded (any hex case, also
 * encoded again) or with `+` for a space, in any mix from one character to the next. It is a plain scan, not a regular
 * expression, so a long or hostile reply cannot make it backtrack.
 */

const MAX_DECODES = 8;
const MARK = "[redacted]";
/** As in scrub(): a shorter secret would blank ordinary text. */
const MIN_LENGTH = 6;
/** The longest run of backslashes, and of repeated `%25`, read as one escape: five layers of nesting. */
const MAX_RUN = 32;
const MAX_REENCODED = 5;
const SHORT_ESCAPE: Readonly<Record<string, string>> = { '"': '"', "/": "/", "\b": "b", "\f": "f", "\n": "n", "\r": "r", "\t": "t" };

/** Where the percent-encoded `byte` that starts at `p` ends, for each way of reading it. */
function percentByte(text: string, p: number, byte: number): number[] {
  if (text[p] !== "%") return [];
  const ends: number[] = [];
  for (let at = p + 1, depth = 0; depth <= MAX_REENCODED; at += 2, depth++) {
    const hex = text.slice(at, at + 2);
    if (/^[0-9a-f]{2}$/i.test(hex) && parseInt(hex, 16) === byte) ends.push(at + 2);
    if (hex !== "25") break;
  }
  return ends;
}

function percentBytes(text: string, p: number, bytes: Iterable<number>): number[] {
  let at = [p];
  for (const byte of bytes) at = [...new Set(at.flatMap((q) => percentByte(text, q, byte)))];
  return at;
}

/** Where a writing of `key` that starts at `start` ends (the longest one), or -1. */
function matchEnd(text: string, start: number, key: string): number {
  const at = Array.from({ length: key.length + 1 }, () => new Set<number>());
  at[0]!.add(start);
  for (let j = 0; j < key.length; j++) {
    const c = key[j]!;
    for (const p of at[j]!) {
      const next = at[j + 1]!;
      if (text[p] === c || (c === " " && text[p] === "+")) next.add(p + 1);
      if (text[p] === "\\") {
        let run = 1;
        while (run < MAX_RUN && text[p + run] === "\\") run++;
        if (c === "\\") for (let n = 1; n <= run; n++) next.add(p + n);
        const q = p + run;
        const hex = text.slice(q + 1, q + 5);
        if (text[q] === "u" && /^[0-9a-f]{4}$/i.test(hex) && parseInt(hex, 16) === c.charCodeAt(0)) next.add(q + 5);
        else if (text[q] !== undefined && text[q] === SHORT_ESCAPE[c]) next.add(q + 1);
      }
      if (text[p] === "%") {
        // Percent-encoding works on a whole code point, which is two units of the key outside the BMP.
        const cp = key.codePointAt(j)!;
        const after = at[j + (cp > 0xffff ? 2 : 1)]!;
        for (const q of percentBytes(text, p, Buffer.from(String.fromCodePoint(cp), "utf8"))) after.add(q);
        // A server that read the header as Latin-1 may encode the one byte.
        if (cp >= 0x80 && cp <= 0xff) for (const q of percentByte(text, p, cp)) after.add(q);
      }
    }
  }
  let end = -1;
  for (const p of at[key.length]!) end = Math.max(end, p);
  return end;
}

/** Ranges of every writing of one secret. */
function secretSpans(s: string, key: string): RedactSpan[] {
  const spans: RedactSpan[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c !== key[0] && c !== "\\" && c !== "%" && !(c === "+" && key[0] === " ")) continue;
    let start = i;
    let last = i;
    if (c === "\\") {
      // One try for a whole run of backslashes: a later start in it matches nothing that this one does not.
      while (s[last + 1] === "\\") last++;
      start = Math.max(i, last + 1 - MAX_RUN);
    }
    const end = matchEnd(s, start, key);
    if (end < 0) {
      i = last;
      continue;
    }
    spans.push([start, end]);
    i = end - 1;
  }
  return spans;
}

function replaceSpans(text: string, spans: RedactSpan[]): string {
  let out = "";
  let kept = 0;
  for (const [start, end] of spans) {
    out += text.slice(kept, start) + MARK;
    kept = end;
  }
  return out + text.slice(kept);
}

/** `text` with every writing of every secret replaced by `[redacted]`. */
export function redactText(text: string, secrets: Iterable<string>): string {
  let s = text;
  for (const key of secrets) {
    if (key.length < MIN_LENGTH) continue;
    s = replaceSpans(s, secretSpans(s, key));
  }
  return s;
}

/** A text decoded from the sentence; character i came from sentence[from[i], to[i]). */
interface Layer {
  text: string;
  from: number[];
  to: number[];
}
export type RedactSpan = [number, number];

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

/** INK-R131: known secrets in literal, JSON-escaped, percent-encoded and form-encoded writing, plus the caller's patterns.
 * Finds in every decoding of `text` and replaces the matching ranges of `text` itself. */
export function redactEncoded(text: string, secrets: readonly string[], find: (decoded: string) => RedactSpan[] = () => []): string {
  let layer: Layer | null = { text, from: Array.from({ length: text.length }, (_, i) => i), to: Array.from({ length: text.length }, (_, i) => i + 1) };
  const spans: RedactSpan[] = [];
  for (let round = 0; layer; round++) {
    // Encoded deeper than we read: none of it can be trusted.
    if (round > MAX_DECODES) return MARK;
    const current = layer;
    const found: RedactSpan[] = [...find(current.text)];
    for (const secret of secrets) found.push(...secretSpans(current.text, secret));
    // Form-encoded text writes spaces as +. Keep the original layer as well, since + may be part of a secret.
    if (current.text.includes("+")) found.push(...find(current.text.replaceAll("+", " ")));
    for (const [s, e] of found) spans.push([current.from[s]!, current.to[e - 1]!]);
    layer = decode(layer);
  }
  spans.sort((a, b) => a[0] - b[0]);
  const merged: RedactSpan[] = [];
  for (const [start, end] of spans) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return replaceSpans(text, merged);
}

/** A string that is itself JSON text is redacted value by value, so that it stays JSON. */
function redactString(s: string, secrets: string[]): string {
  let text = s;
  if (/^\s*[[{"]/.test(s)) {
    try {
      const inner = JSON.parse(s) as unknown;
      const clean = redactValue(inner, secrets);
      if (JSON.stringify(clean) !== JSON.stringify(inner)) text = JSON.stringify(clean);
    } catch {
      // not JSON: the text scan below covers it
    }
  }
  return redactText(text, secrets);
}

/** A parsed JSON value with every string, object key and number that writes a secret redacted. */
export function redactValue(value: unknown, secrets: string[]): unknown {
  if (typeof value === "string") return redactString(value, secrets);
  if (typeof value === "number") return redactText(String(value), secrets) === String(value) ? value : MARK;
  if (Array.isArray(value)) return value.map((v) => redactValue(v, secrets));
  if (!value || typeof value !== "object") return value;
  const entries = new Map<string, unknown>();
  for (const [k, v] of Object.entries(value)) {
    const name = redactString(k, secrets);
    let unique = name;
    // Two names that redact to the same text both stay.
    for (let n = 2; entries.has(unique); n++) unique = `${name}#${n}`;
    entries.set(unique, redactValue(v, secrets));
  }
  return Object.fromEntries(entries);
}
