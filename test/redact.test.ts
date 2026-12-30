/**
 * INK-R127 (VER-92): the desk key is redacted however a reply or an error text writes it. These are the writings no
 * HTTP header can bring back through the CLI (characters outside Latin-1), seeded random mixes, and the shapes of a
 * parsed reply. The CLI tests are in copperleaf-public-web.test.ts.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { circuitStage } from "../src/adapters/copperleaf-circuit.js";
import { redactText, redactValue } from "../src/redact.js";

/** Quotes, a backslash, `/`, `+`, a space, Latin-1, a character outside it, one outside the BMP, `%`. */
const KEY = 'k7"q\\w/e+r t-é€😀%z';

const hex = (n: number, width: number): string => n.toString(16).padStart(width, "0");
const unicode = (c: string): string => c.split("").map((u) => `\\u${hex(u.charCodeAt(0), 4)}`).join("");
const percent = (c: string): string => [...Buffer.from(c, "utf8")].map((b) => `%${hex(b, 2)}`).join("");
const json = (c: string): string => JSON.stringify(c).slice(1, -1);

/** A seeded generator, so that a failing mix can be run again. */
function random(seed: number): (n: number) => number {
  let s = seed;
  return (n) => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    return (s >>> 16) % n;
  };
}

/** `key` with every character written in one of its ways, picked one at a time. */
function mixed(key: string, pick: (n: number) => number): string {
  return [...key]
    .map((c) => {
      const ways = [c, json(c), unicode(c), unicode(c).replace(/[0-9a-f]{4}/g, (h) => h.toUpperCase()), percent(c), percent(c).toUpperCase()];
      if (c === "/") ways.push("\\/");
      if (c === " ") ways.push("+");
      // One half of a surrogate pair escaped, the other not.
      if (c.length === 2) ways.push(`${unicode(c[0]!)}${c[1]!}`, `${c[0]!}${unicode(c[1]!)}`);
      return ways[pick(ways.length)]!;
    })
    .join("");
}

test("INK-R127 VER-92: redactText takes out every writing of the key and keeps the text around it", () => {
  const writings = {
    literal: KEY,
    json: json(KEY),
    jsonTwice: json(json(KEY)),
    unicode: unicode(KEY),
    unicodeTwice: json(unicode(KEY)),
    uri: encodeURIComponent(KEY),
    uriLower: encodeURIComponent(KEY).replace(/%[0-9A-F]{2}/g, (h) => h.toLowerCase()),
    uriTwice: encodeURIComponent(encodeURIComponent(KEY)),
    form: new URLSearchParams({ k: KEY }).toString().slice(2),
  };
  for (const [name, w] of Object.entries(writings)) assert.equal(redactText(`a ${w} b ${w}`, [KEY]), "a [redacted] b [redacted]", name);
  // A server that read the header as Latin-1 may percent-encode the single byte.
  assert.equal(redactText("a k%e9y-desk b", ["kéy-desk"]), "a [redacted] b");
});

test("INK-R127 VER-92: redactText takes out 3000 random mixes of escaped and unescaped characters", () => {
  const pick = random(92);
  for (let i = 0; i < 3000; i++) {
    const w = mixed(KEY, pick);
    assert.equal(redactText(`<${w}>`, [KEY]), "<[redacted]>", w);
  }
});

test("INK-R127 VER-92: redactText leaves other text and short secrets alone, and does not slow down on hostile text", () => {
  const near = `${KEY.slice(0, -1)}y \\u006b %6B7 + \\\\`;
  assert.equal(redactText(near, [KEY]), near);
  assert.equal(redactText("abcde and abc%64e", ["abcde"]), "abcde and abc%64e");
  const started = Date.now();
  for (const hostile of ["\\".repeat(100_000), "%25".repeat(40_000), "a".repeat(100_000), "+".repeat(100_000)]) {
    for (const key of ["\\\\\\\\\\\\x", "%%%%%%x", "aaaaaaaaaaaax", "      x"]) assert.equal(redactText(hostile, [key]), hostile);
  }
  assert.ok(Date.now() - started < 20_000, `${Date.now() - started} ms`);
});

test("INK-R127 VER-92: redactValue covers strings, object keys, numbers and nested JSON text, which stays JSON", () => {
  const inner = JSON.stringify({ [`name ${KEY}`]: [KEY, encodeURIComponent(KEY)], deeper: JSON.stringify({ v: KEY }) });
  const out = redactValue({ inner, [KEY]: 1, [encodeURIComponent(KEY)]: 2, list: [null, true, 3, unicode(KEY)] }, [KEY]) as Record<string, unknown>;
  assert.deepEqual(JSON.parse(out["inner"] as string), { "name [redacted]": ["[redacted]", "[redacted]"], deeper: '{"v":"[redacted]"}' });
  assert.equal(out["[redacted]"], 1);
  assert.equal(out["[redacted]#2"], 2);
  assert.deepEqual(out["list"], [null, true, 3, "[redacted]"]);
  assert.deepEqual(redactValue({ n: 12345678, m: 9 }, ["12345678"]), { n: "[redacted]", m: 9 });
  // A name that a later one replaces in the parsed value is still in the text.
  assert.equal(redactValue('{"a":"k7-hidden","a":1}', ["k7-hidden"]), '{"a":"[redacted]","a":1}');
  const untouched = '{ "a": 1.50 }';
  assert.equal(redactValue(untouched, [KEY]), untouched);
});

test("INK-R127 VER-92: the circuit stage redacts a reply body and a tool error code, whatever makes the call", async () => {
  for (const w of [KEY, unicode(KEY), encodeURIComponent(KEY)]) {
    const stage = circuitStage(
      async (name) =>
        name === "read_circuit_proposal"
          ? { isError: false, body: { proposalId: "p-1", humanSaved: true, proposal: { [w]: w } } }
          : { isError: true, body: { code: `${w} refused` } },
      async () => {},
      [KEY],
    );
    assert.deepEqual((await stage.proposal("cl-1", "p-1"))!.proposal, { "[redacted]": "[redacted]" });
    await assert.rejects(stage.read("cl-1", "demo"), { message: "Copperleaf read_circuit_digest refused: [redacted] refused" });
  }
});
