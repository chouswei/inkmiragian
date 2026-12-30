/**
 * INK-R127 (VER-92): removes a desk key from text a server sent, however the key is written there: literally, with
 * JSON escapes (`\"`, `\\`, `\/`, `\uXXXX`, also escaped again in nested JSON text), percent-encoded (any hex case, also
 * encoded again) or with `+` for a space, in any mix from one character to the next. It is a plain scan, not a regular
 * expression, so a long or hostile reply cannot make it backtrack.
 */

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

/** `text` with every writing of every secret replaced by `[redacted]`. */
export function redactText(text: string, secrets: Iterable<string>): string {
  let s = text;
  for (const key of secrets) {
    if (key.length < MIN_LENGTH) continue;
    let out = "";
    let kept = 0;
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
      out += s.slice(kept, start) + MARK;
      kept = end;
      i = end - 1;
    }
    s = out + s.slice(kept);
  }
  return s;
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
