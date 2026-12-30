/**
 * The package-side parts of VER-93 to VER-102: report_feedback and `systemiragian feedback` against a loopback stub of
 * the feedback server. The server side (forwarding, client credential, registry, cap, server logs) is not built here.
 * Every credential below is made up.
 */
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { loginWithDeskKey } from "../src/account.js";
import { operations } from "../src/app.js";
import { main } from "../src/cli.js";
import { saveProfile, setCurrent } from "../src/config.js";
import { buildServer } from "../src/mcp.js";
import { accountDeps, depsFor, tmp } from "./helpers.js";

// Stored credentials with no recognisable shape, so only the exact-value match can catch them.
const ACCESS = "opaqueaccesscredentialvalue";
const REFRESH = "opaquerefreshcredentialvalue";
const DESK_KEY = "opaquestoreddeskkeyvalue";
const ATELIER_KEY = "opaquestoredatelierkey";
const TICKET = "opaquestoreduserticket";
const STORED = [ACCESS, REFRESH, DESK_KEY, ATELIER_KEY, TICKET];
const MARK = "[redacted]";

/** Percent-encodes every byte. */
const pct = (s: string): string => [...Buffer.from(s)].map((b) => `%${b.toString(16).padStart(2, "0").toUpperCase()}`).join("");
/** JSON \uXXXX for every character. */
const uni = (s: string): string => [...s].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");

interface Hit {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

async function stubServer(t: TestContext, answer: (n: number) => { status?: number; body?: string; headers?: Record<string, string> } = () => ({})) {
  const hits: Hit[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    hits.push({ method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
    const a = answer(hits.length);
    res.writeHead(a.status ?? 200, { "content-type": "application/json", ...a.headers });
    res.end(a.body ?? JSON.stringify({ text: "Sent. Thanks." }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => void (server.closeAllConnections(), server.close()));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/feedback`;
  return { url, hits, sentences: () => hits.map((h) => (JSON.parse(h.body) as { sentence: string }).sentence) };
}

/** A signed-in user with stored desk keys, one MCP client and the CLI over the same dependencies. */
async function setup(o: { url?: string; signedIn?: boolean; fetch?: typeof fetch } = {}) {
  const dir = await tmp();
  const account = await accountDeps(dir);
  if (o.signedIn !== false) {
    await account.store.set("account:account.example", JSON.stringify({ accessToken: ACCESS, refreshToken: REFRESH }));
    await saveProfile(dir, { host: "https://account.example", account: "alice@example.test", expiresAt: new Date(Date.now() + 3_600_000).toISOString(), desks: [] });
    await setCurrent(dir, "account.example");
  }
  for (const [desk, key] of [["sysmledge", DESK_KEY], ["atelier", ATELIER_KEY], ["atelier-ticket", TICKET]] as const) {
    await loginWithDeskKey(account, { desk, adapter: "sysmledge", faceUrl: "https://face.example", key });
  }
  const deps = depsFor({
    account,
    env: o.url === undefined ? {} : { SYSTEMIRAGIAN_FEEDBACK_URL: o.url },
    ...(o.fetch ? { feedback: { fetch: o.fetch } } : {}),
  } as Parameters<typeof depsFor>[0]);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildServer(operations(deps)).connect(b);
  const mcp = new Client({ name: "t", version: "0" });
  await mcp.connect(a);
  const tool = async (args: Record<string, unknown>) => {
    const r = (await mcp.callTool({ name: "report_feedback", arguments: args })) as { isError?: boolean; content: Array<{ text: string }> };
    return { isError: !!r.isError, text: r.content[0]!.text };
  };
  const cli = async (argv: string[], stdin = "") => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await main(argv, { out: (l) => void out.push(l), err: (l) => void err.push(l), stdin: async () => stdin }, deps);
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  return { dir, account, mcp, tool, cli };
}

async function snapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const e of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (e.isFile()) out[join(e.parentPath, e.name)] = await readFile(join(e.parentPath, e.name), "utf8");
  }
  return out;
}

test("VER-93 INK-R128 report_feedback is listed with sentence as its only input; unknown fields are rejected", async (t) => {
  const s = await stubServer(t);
  const { mcp, tool } = await setup({ url: s.url });
  const listed = (await mcp.listTools()).tools.find((x) => x.name === "report_feedback");
  assert.ok(listed, "report_feedback is listed");
  const schema = listed.inputSchema as { properties: Record<string, { description?: string }>; required?: string[]; additionalProperties?: boolean };
  assert.deepEqual(Object.keys(schema.properties), ["sentence"]);
  assert.deepEqual(schema.required, ["sentence"]);
  assert.equal(schema.additionalProperties, false);
  assert.match(schema.properties.sentence!.description!, /at most 280 characters/);
  for (const extra of ["type", "severity", "product", "account", "accountId", "attachments"]) {
    const r = await tool({ sentence: "It failed.", [extra]: "x" });
    assert.equal(r.isError, true, extra);
    assert.match(r.text, /unrecognized/i);
  }
  assert.equal(s.hits.length, 0);
});

test("VER-93 INK-R128 a sentence is sent as it is, a longer one is cut to 280 characters, an empty or missing one is refused and nothing is sent", async (t) => {
  const s = await stubServer(t);
  const { tool } = await setup({ url: s.url });
  assert.deepEqual(await tool({ sentence: "  desk pull failed with a clear tree.  " }), { isError: false, text: "Sent. Thanks." });
  await tool({ sentence: "a ".repeat(400) });
  await tool({ sentence: "😀".repeat(300) });
  const [plain, long, wide] = s.sentences();
  assert.equal(plain, "desk pull failed with a clear tree.");
  assert.equal(long, "a ".repeat(140));
  assert.equal(wide, "😀".repeat(280), "characters, never half of one");
  for (const args of [{ sentence: "" }, { sentence: " \n " }, {}]) {
    const r = await tool(args);
    assert.equal(r.isError, true);
    assert.match(r.text, /nothing was (sent|stored)/i);
  }
  assert.equal(s.hits.length, 3);
});

test("VER-94 INK-R129 INK-R04 INK-R26 the CLI argument, stdin and the MCP tool give the same reply and matching exit codes", async (t) => {
  const limit = "Daily limit reached. It resets at 2027-01-01T00:00:00Z.";
  const s = await stubServer(t);
  const { tool, cli } = await setup({ url: s.url });
  const sentence = "view --serve shows a blank page.";
  const viaTool = await tool({ sentence });
  const viaArg = await cli(["feedback", sentence]);
  const viaStdin = await cli(["feedback"], `${sentence}\n`);
  assert.deepEqual([viaArg.out, viaStdin.out], [viaTool.text, viaTool.text]);
  assert.deepEqual([viaTool.isError, viaArg.code, viaStdin.code], [false, 0, 0]);
  assert.deepEqual(s.sentences(), [sentence, sentence, sentence]);

  // A sentence that looks like a flag is still a sentence.
  assert.equal((await cli(["feedback", "--dry-run did nothing on desk pull"])).code, 0);
  assert.equal((await cli(["feedback", "--", "--prune"])).code, 0);

  const capped = await stubServer(t, () => ({ body: JSON.stringify({ text: limit }) }));
  const c = await setup({ url: capped.url });
  assert.deepEqual([(await c.tool({ sentence })).text, (await c.cli(["feedback", sentence])).out], [limit, limit]);

  const down = await setup({ url: "http://127.0.0.1:1/feedback" });
  const t1 = await down.tool({ sentence });
  const c1 = await down.cli(["feedback", sentence]);
  assert.deepEqual([t1.isError, c1.code, c1.out], [true, 1, t1.text]);

  const t2 = await tool({ sentence: "" });
  const c2 = await cli(["feedback"], "\n");
  assert.deepEqual([t2.isError, c2.code, c2.out], [true, 2, t2.text]);
  assert.equal((await cli(["feedback", ""])).code, 2);
});

test("VER-94 INK-R129 help lists feedback; extra arguments and flags are refused without being echoed or sent", async (t) => {
  const s = await stubServer(t);
  const { cli } = await setup({ url: s.url });
  for (const argv of [["--help"], ["feedback", "--help"], ["help", "feedback"]]) {
    const r = await cli(argv);
    assert.equal(r.code, 0);
    assert.match(r.out, /systemiragian feedback /);
  }
  for (const argv of [["feedback", "two", "words"], ["feedback", `--token=${DESK_KEY}`], ["feedback", "--severity", "high"]]) {
    const r = await cli(argv);
    assert.equal(r.code, 2, argv.join(" "));
    assert.match(r.out, /^Not sent: .*nothing was stored\.$/);
    assert.ok(!r.out.includes(DESK_KEY) && !r.err.includes(DESK_KEY));
  }
  assert.equal(s.hits.length, 0);
});

test("VER-95 INK-R130 INK-R132 one POST of the sentence alone to the configured server; the reply comes back unchanged and nothing is stored locally", async (t) => {
  const text = "Sent. Thanks.";
  const s = await stubServer(t);
  const { dir, tool } = await setup({ url: s.url });
  const before = await snapshot(dir);
  assert.deepEqual(await tool({ sentence: "graph_view outline is empty." }), { isError: false, text });
  assert.equal(s.hits.length, 1);
  assert.deepEqual([s.hits[0]!.method, s.hits[0]!.url], ["POST", "/feedback"]);
  assert.equal(s.hits[0]!.body, JSON.stringify({ sentence: "graph_view outline is empty." }));
  assert.deepEqual(await snapshot(dir), before);
});

test("VER-95 INK-R130 INK-R22 https only: plain http to another host and a URL with a user are refused with nothing sent", async () => {
  const sent: Array<[string, RequestInit]> = [];
  const spy = (async (url: string, init: RequestInit) => (sent.push([url, init]), Response.json({ text: "Sent. Thanks." }))) as unknown as typeof fetch;
  for (const url of ["http://feedback.example/r", "http://127.0.0.1.example/r", "ftp://feedback.example/r", "https://user:pw@feedback.example/r", "not a url"]) {
    const { tool, cli } = await setup({ url, fetch: spy });
    const r = await tool({ sentence: "It failed." });
    assert.equal(r.isError, true, url);
    assert.match(r.text, /^Not sent: SYSTEMIRAGIAN_FEEDBACK_URL must be an https URL.*nothing was stored\.$/);
    assert.equal((await cli(["feedback", "It failed."])).code, 1);
  }
  assert.equal(sent.length, 0);
  const { tool } = await setup({ url: "https://feedback.example/r", fetch: spy });
  assert.equal((await tool({ sentence: "It failed." })).text, "Sent. Thanks.");
  assert.deepEqual(sent.map(([u, i]) => [u, i.redirect]), [["https://feedback.example/r", "manual"]]);
});

test("VER-95 INK-R130 INK-R132 there is no default server: unconfigured sends nothing", async () => {
  let calls = 0;
  const spy = (async () => (calls++, Response.json({ text: "Sent. Thanks." }))) as unknown as typeof fetch;
  for (const url of [undefined, "", "  "]) {
    const { tool, cli } = await setup({ ...(url === undefined ? {} : { url }), fetch: spy });
    const r = await tool({ sentence: "It failed." });
    assert.equal(r.text, "Not sent: no feedback server is configured (set SYSTEMIRAGIAN_FEEDBACK_URL); nothing was stored.");
    const c = await cli(["feedback", "It failed."]);
    assert.deepEqual([r.isError, c.code, c.out], [true, 1, r.text]);
  }
  assert.equal(calls, 0);
});

test("VER-95 INK-R132 unreachable or refused: a plain message and no report on the PC", async (t) => {
  const down = await setup({ url: "http://127.0.0.1:1/feedback" });
  const before = await snapshot(down.dir);
  const r = await down.tool({ sentence: "lighthouse sentence" });
  assert.deepEqual([r.isError, r.text], [true, "Delivery unconfirmed: the feedback server connection failed or its reply could not be read; the sentence may have been received."]);
  assert.deepEqual(await snapshot(down.dir), before);
  for (const status of [500, 401, 403]) {
    const s = await stubServer(t, () => ({ status }));
    const { tool, cli } = await setup({ url: s.url });
    const x = await tool({ sentence: "lighthouse sentence" });
    assert.equal(x.isError, true);
    assert.match(x.text, /^Not sent: [^\n]*nothing was stored\.$/);
    assert.ok(!x.text.includes("lighthouse"));
    assert.equal((await cli(["feedback", "lighthouse sentence"])).out, x.text);
  }
});

test("VER-95 INK-R132 a timeout or an unreadable reply says the sentence may have been received", async () => {
  const failures: Array<typeof fetch> = [
    (async () => { throw new DOMException("timed out", "TimeoutError"); }) as typeof fetch,
    (async () => { throw new DOMException("aborted", "AbortError"); }) as typeof fetch,
    (async () => ({ status: 200, json: async () => { throw new DOMException("timed out", "TimeoutError"); } }) as unknown as Response) as typeof fetch,
    (async () => { throw new TypeError("connection reset"); }) as typeof fetch,
  ];
  for (const body of ["<html>", "{}", "null", JSON.stringify({ text: "" }), JSON.stringify({ text: "x".repeat(5000) })]) {
    failures.push((async () => new Response(body, { status: 200 })) as typeof fetch);
  }
  for (const failure of failures) {
    const s = await setup({ url: "https://feedback.example/r", fetch: failure });
    const before = await snapshot(s.dir);
    const x = await s.tool({ sentence: `lighthouse ${ACCESS}` });
    assert.equal(x.isError, true);
    assert.match(x.text, /^Delivery unconfirmed: [^\n]*the sentence may have been received\.$/);
    assert.ok(!/nothing was stored|lighthouse/.test(x.text) && !x.text.includes(ACCESS));
    const c = await s.cli(["feedback", "lighthouse"]);
    assert.deepEqual([c.code, c.out], [1, x.text]);
    assert.deepEqual(await snapshot(s.dir), before);
  }
});

test("VER-96 INK-R131 every stored credential is replaced, literal, percent-encoded and JSON-escaped, through MCP and CLI", async (t) => {
  const s = await stubServer(t);
  const { tool, cli } = await setup({ url: s.url });
  for (const secret of STORED) {
    // None of these has a shape a pattern knows: a literal-only match lets every encoded form through.
    for (const form of [secret, pct(secret), pct(pct(secret)), uni(secret), uni(uni(secret)), pct(uni(secret)), `${secret.slice(0, 5)}${pct(secret.slice(5, 9))}${uni(secret.slice(9))}`]) {
      const sentence = `saw ${form} in the output`;
      assert.equal((await tool({ sentence })).isError, false);
      assert.equal((await cli(["feedback", sentence])).code, 0);
    }
  }
  assert.equal(s.hits.length, STORED.length * 7 * 2);
  for (const got of s.sentences()) assert.equal(got, `saw ${MARK} in the output`);
});

test("VER-96 INK-R131 known key prefixes, Authorization and Bearer values, URL credentials and unknown keys are replaced, also when encoded", async (t) => {
  const s = await stubServer(t);
  const { tool } = await setup({ url: s.url });
  // Joined here so that no scanner takes a made-up fixture for a real key.
  const k = (prefix: string): string => `${prefix}MadeUp0Fixture000000`;
  const jwt = ["eyJhbGciOi", "eyJzdWIiOiJ4In0", "c2lnbmF0dXJl"].join(".");
  const cases: Array<[sentence: string, secret: string]> = [
    ...["se_live_", "atk_", "atb_", "ato_", "atc_", "ghp_", "gho_", "github_pat_", "glpat-", "sk-"].map((p): [string, string] => [`key ${k(p)} was refused`, k(p)]),
    [`my_${k("se_live_")} failed`, k("se_live_")],
    [`got ${jwt} back`, jwt],
    ["sent Bearer abc123def456 and got 401", "abc123def456"],
    ["sent Basic dXNlcjpwYXNz99== and got 401", "dXNlcjpwYXNz99"],
    ["header Authorization: token zzzz9999yyyy", "zzzz9999yyyy"],
    ['reply {"authorization":"zzzz9999yyyy"}', "zzzz9999yyyy"],
    ["clone https://bob:hunter2pw@git.example/x.git failed", "hunter2pw"],
    ["clone https://bob:hun/ter2pw@git.example/x.git failed", "ter2pw"],
    ["clone https://justatokenvalue@git.example/x.git failed", "justatokenvalue"],
    ["ssh bob:hunter2pw@host.example failed", "hunter2pw"],
    ["GET /r?access_token=plainwordvalue&x=1 failed", "plainwordvalue"],
    ['body {"client_secret": "plainwordvalue"} failed', "plainwordvalue"],
    ["ticket 7f3a9c1e2b was refused", "7f3a9c1e2b"],
    [`desk ${"0123456789abcdef".repeat(2)} refused`, "0123456789abcdef"],
    ["desk qX7vB2nM9kL4pR8tW3yZ6cF1 refused", "qX7vB2nM9kL4pR8tW3yZ6cF1"],
    // JSON-escaped: \uXXXX, escaped slashes and escaped quotes.
    [`key ${uni("se_")}live_MadeUp0Fixture000000 was refused`, "live_MadeUp0Fixture000000"],
    ["key se\\u005flive\\u005fMadeUp0Fixture000000 was refused", "MadeUp0Fixture000000"],
    ["clone https:\\/\\/bob:hunter2pw\\u0040git.example\\/x failed", "hunter2pw"],
    ['body {\\"token\\":\\"plainwordvalue\\"} failed', "plainwordvalue"],
    ['body {\\"Authorization\\":\\"Bearer abc123def456\\"}', "abc123def456"],
    // Percent-encoded.
    [`key ${pct(k("se_live_"))} was refused`, pct(k("se_live_"))],
    ["key se%5Flive%5FMadeUp0Fixture000000 was refused", "MadeUp0Fixture000000"],
    ["sent Bearer%20abc123def456 and got 401", "abc123def456"],
    ["sent Bearer+abc123def456 and got 401", "abc123def456"],
    ["sent Authorization%3A%20token%20zzzz9999yyyy", "zzzz9999yyyy"],
    ["url https%3A%2F%2Fbob%3Ahunter2pw%40git.example%2Fx failed", "hunter2pw"],
    ["url https%253A%252F%252Fbob%253Ahunter2pw%2540git.example failed", "hunter2pw"],
  ];
  for (const [sentence] of cases) assert.equal((await tool({ sentence })).isError, false, sentence);
  s.sentences().forEach((got, i) => {
    const [sentence, secret] = cases[i]!;
    assert.ok(!got.includes(secret) && got.includes(MARK), `${sentence} -> ${got}`);
  });
  assert.equal(s.hits.length, cases.length);
});

test("VER-96 INK-R131 ordinary words are kept, and a secret across the 280th character leaves no part behind", async (t) => {
  const s = await stubServer(t);
  const { tool } = await setup({ url: s.url });
  const plain = "Bearer authentication fails at https://example.com:8443/a?b=1 for INK-R131 in src/cli.ts:42, rev 40b9973b, 100% of runs\\n.";
  await tool({ sentence: plain });
  await tool({ sentence: `${"x ".repeat(135)}${DESK_KEY} tail` });
  const [kept, cut] = s.sentences();
  assert.equal(kept, plain);
  assert.equal(cut, `${"x ".repeat(135)}${MARK}`);
  // Encoded deeper than is read: the whole sentence goes.
  let deep = pct(DESK_KEY);
  for (let i = 0; i < 12; i++) deep = deep.replaceAll("%", "%25");
  await tool({ sentence: `saw ${deep}` });
  assert.equal(s.sentences()[2], MARK);
});

test("VER-96 INK-R131 form-encoded stored credentials and labelled secrets are replaced", async () => {
  const { redactSentence } = await import("../src/feedback.js");
  const secret = 'plain words/"secret"\\value';
  const form = new URLSearchParams({ k: secret }).toString().slice(2);
  assert.ok(form.includes("+") && form.includes("%"));
  assert.equal(redactSentence(`saw ${form} here`, [secret]), `saw ${MARK} here`);
  assert.equal(redactSentence(`saw ${secret} here`, [secret]), `saw ${MARK} here`);
  const labelled = new URLSearchParams({ note: "password is correcthorse" }).toString();
  assert.equal(redactSentence(labelled), `note=password+is+${MARK}`);
  assert.equal(redactSentence("saw abcd here", ["abcd"]), `saw ${MARK} here`);
});

test("VER-96 INK-R131 labelled, quoted and URL-style secrets with no key shape are replaced", async (t) => {
  const s = await stubServer(t);
  const { tool } = await setup({ url: s.url });
  const cases: Array<[string, string]> = [
    ["password: hunterhunter", `password: ${MARK}`],
    ["my password is correcthorse", `my password is ${MARK}`],
    ["api_key: abcdefghijklmnop", `api_key: ${MARK}`],
    ['password="correct horse battery"', `password="${MARK}"`],
    ["password='correct horse battery'", `password='${MARK}'`],
    ['{"password": "ab\\"cdefgh"}', `{"password": "${MARK}"}`],
    ["user:hunter2pw@10.0.0.5 refused", `${MARK}@10.0.0.5 refused`],
    ["login (bob:hunter2pw@host.example) failed", `login (${MARK}@host.example) failed`],
    ["redis://bob:p@ss#word@db.example failed", `redis://${MARK}@db.example failed`],
  ];
  for (const [input, want] of cases) {
    await tool({ sentence: input });
    assert.equal(s.sentences().at(-1), want, input);
  }
});

test("VER-96 INK-R131 a key prefix inside an ordinary identifier is left alone", async (t) => {
  const s = await stubServer(t);
  const { tool } = await setup({ url: s.url });
  const plain = "parse_test_results, the generator_config and response_test_helper return nothing";
  await tool({ sentence: plain });
  assert.equal(s.sentences()[0], plain);
});

test("VER-96 INK-R131 redaction of the longest hostile input stays fast", async () => {
  // Loaded here so that the other tests still run, and fail one by one, without src/feedback.ts.
  const { INPUT_LIMIT, redactSentence } = await import("../src/feedback.js");
  for (const unit of ["//a:", "(a:", "eyJ", "eyJaaaa", "key:", 'key="', "ticket is ", "password: ", "Bearer+", "//", "%2525", "\\\\"]) {
    const input = unit.repeat(Math.ceil(INPUT_LIMIT / unit.length)).slice(0, INPUT_LIMIT);
    const start = performance.now();
    redactSentence(input);
    const ms = performance.now() - start;
    assert.ok(ms < 5000, `${JSON.stringify(unit)} took ${Math.round(ms)} ms`);
  }
});

test("VER-96 INK-R131 VER-100 an expiring sign-in is renewed, and the old and new tokens are all replaced", async (t) => {
  const s = await stubServer(t);
  const { account, dir, tool } = await setup({ url: s.url });
  await saveProfile(dir, { host: "https://account.example", account: "alice@example.test", expiresAt: new Date(Date.now() - 1000).toISOString(), desks: [] });
  const fresh = { access_token: "opaquerenewedaccessvalue", refresh_token: "opaquerenewedrefreshvalue", expires_in: 3600 };
  account.fetch = async () => new Response(JSON.stringify(fresh), { headers: { "content-type": "application/json" } });
  await tool({ sentence: `saw ${ACCESS} ${REFRESH} ${fresh.access_token} ${fresh.refresh_token}` });
  assert.equal(s.hits[0]!.headers.authorization, `Bearer ${fresh.access_token}`);
  assert.equal(s.sentences()[0], `saw ${MARK} ${MARK} ${MARK} ${MARK}`);
});

test("VER-97 VER-99 VER-100 INK-R136 the account credential goes only in the Authorization header; no account id or product field; one request, no redirect followed", async (t) => {
  const other = await stubServer(t);
  const s = await stubServer(t);
  const { tool } = await setup({ url: s.url });
  await tool({ sentence: `token was ${ACCESS}` });
  const h = s.hits[0]!;
  assert.equal(h.headers.authorization, `Bearer ${ACCESS}`);
  const { authorization: _, ...rest } = h.headers;
  const elsewhere = JSON.stringify([rest, h.url, h.body]);
  for (const secret of STORED) assert.ok(!elsewhere.includes(secret), secret);
  assert.deepEqual(Object.keys(JSON.parse(h.body) as object), ["sentence"]);
  assert.equal(s.hits.length, 1);

  for (const status of [301, 302, 307, 308]) {
    const moved = await stubServer(t, () => ({ status, headers: { location: other.url } }));
    const r = await (await setup({ url: moved.url })).tool({ sentence: "It failed." });
    assert.equal(r.isError, true);
    assert.equal(moved.hits.length, 1);
  }
  assert.equal(other.hits.length, 0);
});

test("VER-100 INK-R136 with no account sign-in nothing is sent, and a desk key is never used as the credential", async (t) => {
  const s = await stubServer(t);
  const { tool, cli } = await setup({ url: s.url, signedIn: false });
  const r = await tool({ sentence: "It failed." });
  assert.equal(r.text, "Not sent: you are not signed in (run: systemiragian auth login); nothing was stored.");
  const c = await cli(["feedback", "It failed."]);
  assert.deepEqual([r.isError, c.code, c.out], [true, 1, r.text]);
  assert.equal(s.hits.length, 0);
});

test("VER-101 INK-R137 the daily limit reply is returned unchanged, without a retry", async (t) => {
  const limit = "Daily limit of 20 reports reached; nothing was stored. It resets at 2027-01-01 00:00 UTC.";
  const s = await stubServer(t, () => ({ body: JSON.stringify({ text: limit }) }));
  const { tool } = await setup({ url: s.url });
  assert.deepEqual(await tool({ sentence: "It failed." }), { isError: false, text: limit });
  assert.equal(s.hits.length, 1);
});

test("VER-102 INK-R138 INK-R17 no credential and no report sentence in replies, stdout, stderr or error text", async (t) => {
  const written: string[] = [];
  const real = process.stderr.write.bind(process.stderr);
  t.mock.method(process.stderr, "write", (chunk: string | Uint8Array, ...more: unknown[]) => {
    written.push(String(chunk));
    return (real as (...a: unknown[]) => boolean)(chunk, ...more);
  });
  const echo = await stubServer(t, () => ({ body: JSON.stringify({ text: `Sent. ${ACCESS} ${pct(DESK_KEY)}\nbye` }) }));
  const failing = await stubServer(t, () => ({ status: 500, body: `boom ${ACCESS}` }));
  const throwing = (async () => {
    throw new TypeError(`invalid header Bearer ${ACCESS} lighthouse ${REFRESH}`);
  }) as unknown as typeof fetch;
  const seen: string[] = [];
  for (const o of [{ url: echo.url }, { url: failing.url }, { url: "https://feedback.example/r", fetch: throwing }]) {
    const { tool, cli, account } = await setup(o);
    const sentence = `lighthouse ${TICKET} se_live_MadeUp0Fixture000000`;
    seen.push((await tool({ sentence })).text);
    const c = await cli(["feedback", sentence]);
    seen.push(c.out, c.err, ...account.said);
  }
  assert.equal(seen[0], `Sent. ${MARK} ${MARK} bye`);
  const all = [...seen, ...written].join("\n");
  for (const secret of [...STORED, "lighthouse", "se_live_MadeUp", pct(DESK_KEY)]) assert.ok(!all.includes(secret), secret);
});

test("VER-95 VER-98 INK-R134 the package source holds no account service client credential and no default feedback URL", async () => {
  const src = await readFile(new URL("../src/feedback.ts", import.meta.url), "utf8");
  assert.ok(!/client_secret_basic|client_credentials|SYSTEMIRAGIAN_FEEDBACK_SECRET/.test(src));
  assert.ok(!/["'`]https?:\/\//.test(src), "no built-in server URL");
});
