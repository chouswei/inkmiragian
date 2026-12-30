import assert from "node:assert/strict";
import { chmod, readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { knownDesks, login, loginWithAccountToken, loginWithDeskKey, logout, refresh, resolveDesk, status, switchAccount } from "../src/account.js";
import { assertSafeUrl } from "../src/config.js";
import { Refusal } from "../src/errors.js";
import { FileSecretStore, MacKeychainStore, openStore, SecretToolStore, WindowsCredStore, type Exec } from "../src/store.js";
import { accountDeps, stubAccount, tmp } from "./helpers.js";

const mode = async (p: string) => (await stat(p)).mode & 0o777;

test("INK-R14 login: shows user code and URL, polls through pending and slow_down, stores a scoped expiring token", async () => {
  const acct = await stubAccount();
  try {
    acct.state.pendingPolls = 2;
    acct.state.slowDown = true;
    const dir = await tmp();
    const sleeps: number[] = [];
    const d = await accountDeps(dir, { sleep: async (ms) => void sleeps.push(ms) });
    const p = await login(d, acct.url);
    assert.ok(d.said.some((l) => l.includes("ABCD-1234") && l.includes("https://account.example/device")));
    assert.equal(p.account, "alice@example.test");
    assert.deepEqual(p.desks.map((x) => x.desk), ["sysmledge"]);
    assert.ok(Date.parse(p.expiresAt) > Date.now());
    assert.ok(sleeps.includes(6000), `slow_down adds 5 s: ${sleeps}`); // 1 s interval + 5 s
    assert.ok(sleeps.length >= 3);
    assert.ok(!d.said.join("\n").includes(acct.issued.access), "the token is never printed");
  } finally {
    await acct.close();
  }
});

test("INK-R14 login: denied, expired device code and a rejected entitlement store nothing", async () => {
  const acct = await stubAccount();
  try {
    for (const [k, code] of [["deny", "notLoggedIn"], ["expire", "tokenExpired"]] as const) {
      const dir = await tmp();
      acct.state.deny = k === "deny";
      acct.state.expire = k === "expire";
      await assert.rejects(login(await accountDeps(dir), acct.url), (e: Refusal) => e.code === code);
      assert.deepEqual(await readdir(dir), []);
    }
    acct.state.deny = acct.state.expire = false;
    const dir = await tmp();
    await assert.rejects(loginWithAccountToken(await accountDeps(dir), acct.url, "wrong-token-123456"), (e: Refusal) => e.code === "tokenExpired");
    assert.deepEqual(await readdir(dir), []);
  } finally {
    await acct.close();
  }
});

test("INK-R16 INK-R22 login: token file 0600 in a 0700 dir (also under a permissive umask), metadata holds no token", async () => {
  const acct = await stubAccount();
  const old = process.umask(0);
  try {
    const dir = await tmp();
    const d = await accountDeps(dir);
    await login(d, acct.url);
    const secrets = join(dir, "secrets");
    assert.equal(await mode(secrets), 0o700);
    const files = await readdir(secrets);
    assert.equal(files.length, 1);
    assert.equal(await mode(join(secrets, files[0]!)), 0o600);
    for (const sub of ["accounts", "state.json"]) {
      const p = join(dir, sub);
      const all = sub === "state.json" ? [p] : (await readdir(p)).map((f) => join(p, f));
      for (const f of all) assert.ok(!(await readFile(f, "utf8")).includes(acct.issued.access), f);
    }
    await chmod(join(secrets, files[0]!), 0o644);
    await new FileSecretStore(secrets).set("account:x", "v");
    assert.equal(await mode(join(secrets, "account_x.secret")), 0o600);
  } finally {
    process.umask(old);
    await acct.close();
  }
});

test("INK-R22 plain http to a non-loopback host is refused (account host and desk face)", async () => {
  for (const u of ["http://account.example", "http://localhost.evil.com", "ftp://localhost", "nope"]) {
    assert.throws(() => assertSafeUrl(u), (e: Refusal) => e.code === "insecureUrl", u);
  }
  for (const u of ["https://account.example", "http://localhost:3000", "http://127.0.0.1:8080/mcp"]) assertSafeUrl(u);
  const d = await accountDeps(await tmp());
  await assert.rejects(login(d, "http://account.example"), (e: Refusal) => e.code === "insecureUrl");
  await assert.rejects(loginWithDeskKey(d, { desk: "x", adapter: "sysmledge", faceUrl: "http://face.example", key: "k-123456" }), (e: Refusal) => e.code === "insecureUrl");
});

test("INK-R15 status, refresh, switch and logout (revoked server side, local copy gone)", async () => {
  const acct = await stubAccount();
  try {
    const dir = await tmp();
    const d = await accountDeps(dir);
    assert.equal((await status(d)).signedIn, false);
    await login(d, acct.url);
    const s = await status(d);
    assert.ok(s.signedIn && s.live && s.account === "alice@example.test" && s.desks[0] === "sysmledge" && s.expiresAt);
    const old = acct.issued.access;
    await refresh(d);
    assert.notEqual(acct.issued.access, old);
    assert.equal(acct.state.refreshCount, 1);
    assert.equal((await switchAccount(d)).available.length, 1);
    await assert.rejects(switchAccount(d, "https://other.example"), (e: Refusal) => e.code === "notLoggedIn");
    const out = await logout(d);
    assert.equal(out.revoked, true);
    assert.ok(acct.state.revoked.includes(acct.issued.refresh) && acct.state.revoked.includes(acct.issued.access));
    assert.deepEqual(await readdir(join(dir, "secrets")), []);
    assert.equal((await status(d)).signedIn, false);
    await assert.rejects(logout(d), (e: Refusal) => e.code === "notLoggedIn");
  } finally {
    await acct.close();
  }
});

test("INK-R15 logout deletes locally even when the account service is unreachable", async () => {
  const acct = await stubAccount();
  const dir = await tmp();
  const d = await accountDeps(dir);
  await login(d, acct.url);
  await acct.close();
  const out = await logout(d);
  assert.equal(out.revoked, false);
  assert.deepEqual(await readdir(join(dir, "secrets")), []);
});

test("INK-R15 login --with-token (account): headless token works, has no refresh token", async () => {
  const acct = await stubAccount();
  try {
    const d = await accountDeps(await tmp());
    const p = await loginWithAccountToken(d, acct.url, acct.issued.access);
    assert.equal(p.account, "alice@example.test");
    const r = await resolveDesk(d, "sysmledge");
    assert.equal(r.bearer, acct.issued.access);
    await assert.rejects(refresh(d), (e: Refusal) => e.code === "tokenExpired");
  } finally {
    await acct.close();
  }
});

test("INK-R30 login --with-token --desk: a legacy key is stored under R16 and resolves as the Bearer", async () => {
  const dir = await tmp();
  const d = await accountDeps(dir);
  await loginWithDeskKey(d, { desk: "sysmledge", adapter: "sysmledge", faceUrl: "https://face.example", projectId: "p1", key: "se_live_legacykey000000" });
  const r = await resolveDesk(d, "sysmledge");
  assert.deepEqual([r.kind, r.bearer, r.link.projectId], ["legacy", "se_live_legacykey000000", "p1"]);
  const meta = await readFile(join(dir, "desks", "sysmledge.json"), "utf8");
  assert.ok(!meta.includes("legacykey"));
  assert.equal(await mode(join(dir, "desks", "sysmledge.json")), 0o600);
  const rows = await knownDesks(d);
  // INK-R40 builtinLink: the public Datumleaf link is always listed beside the linked desks.
  assert.deepEqual(rows.map((x) => [x.link.desk, x.kind, x.signedIn]), [["sysmledge", "legacy", true], ["datumleaf", "builtin", true]]);
  await logout(d, "sysmledge");
  assert.deepEqual((await knownDesks(d)).map((x) => [x.link.desk, x.kind]), [["datumleaf", "builtin"]]);
});

test("INK-R29 resolveDesk: expired token is refreshed once; no refresh token gives tokenExpired; unknown desk gives noSuchDesk", async () => {
  const acct = await stubAccount();
  try {
    acct.state.accessTtlSec = 30; // inside the 60 s skew: every resolve refreshes
    const d = await accountDeps(await tmp());
    await login(d, acct.url);
    const r = await resolveDesk(d, "sysmledge");
    assert.equal(acct.state.refreshCount, 1);
    assert.equal(r.bearer, acct.issued.access);
    await assert.rejects(resolveDesk(d, "nope"), (e: Refusal) => e.code === "noSuchDesk");
    const d2 = await accountDeps(await tmp(), { now: () => Date.now() + 7200_000 });
    await loginWithAccountToken(d2, acct.url, acct.issued.access);
    const later = { ...d2, now: () => Date.now() + 99_999_999_999 };
    await assert.rejects(resolveDesk(later, "sysmledge"), (e: Refusal) => e.code === "tokenExpired");
  } finally {
    await acct.close();
  }
});

test("INK-R16 keychain backend: the secret goes through stdin, never argv; a missing keychain falls back to the 0600 file", async () => {
  const seen: Array<{ args: string[]; stdin?: string }> = [];
  const mem = new Map<string, string>();
  const exec: Exec = async (_c, args, stdin) => {
    seen.push({ args, ...(stdin !== undefined ? { stdin } : {}) });
    const key = args.at(-1)!;
    if (args[0] === "store") mem.set(key, stdin ?? "");
    if (args[0] === "lookup") return mem.has(key) ? { code: 0, stdout: mem.get(key)! } : { code: 1, stdout: "" };
    if (args[0] === "clear") mem.delete(key);
    return { code: 0, stdout: "" };
  };
  const kc = new SecretToolStore(exec);
  await kc.set("account:h", "SECRET-VALUE-123");
  assert.equal(await kc.get("account:h"), "SECRET-VALUE-123");
  assert.ok(!seen.some((s) => s.args.join(" ").includes("SECRET-VALUE")));
  assert.ok(seen.some((s) => s.stdin === "SECRET-VALUE-123"));
  await kc.delete("account:h");
  assert.equal(await kc.get("account:h"), null);
  const dir = await tmp();
  assert.equal((await openStore(dir, {}, exec, "linux")).kind, "keychain");
  const noKc: Exec = async () => Promise.reject(new Error("ENOENT"));
  // INK-R16: no keychain falls back to the 0600 file with exactly one notice; `keychain` still refuses.
  const said: string[] = [];
  const fb = await openStore(dir, {}, noKc, "linux", (l) => said.push(l));
  assert.equal(fb.kind, "file");
  assert.equal(said.length, 1);
  assert.match(said[0]!, /0600/);
  assert.ok(said[0]!.includes(join(dir, "secrets")));
  assert.match(said[0]!, /SYSTEMIRAGIAN_KEYCHAIN/);
  await fb.set("account:h", "TOKEN-VALUE-XYZ");
  assert.ok(!said[0]!.includes("TOKEN-VALUE-XYZ"));
  assert.equal(await fb.get("account:h"), "TOKEN-VALUE-XYZ");
  assert.equal((await stat(join(dir, "secrets", "account_h.secret"))).mode & 0o777, 0o600);
  assert.equal((await stat(join(dir, "secrets"))).mode & 0o777, 0o700);
  assert.equal((await openStore(dir, { SYSTEMIRAGIAN_KEYCHAIN: "auto" }, noKc, "linux", () => {})).kind, "file");
  assert.equal((await openStore(dir, {}, exec, "freebsd", () => {})).kind, "file");
  const none: string[] = [];
  assert.equal((await openStore(dir, {}, exec, "linux", (l) => none.push(l))).kind, "keychain");
  assert.equal(none.length, 0);
  await assert.rejects(
    openStore(dir, { SYSTEMIRAGIAN_KEYCHAIN: "keychain" }, noKc, "linux", () => {}),
    (e: unknown) => e instanceof Refusal && e.code === "noKeychain" && /SYSTEMIRAGIAN_KEYCHAIN/.test(e.message),
  );
  assert.equal((await openStore(dir, { SYSTEMIRAGIAN_KEYCHAIN: "keychain" }, exec, "linux")).kind, "keychain");
  const quiet: string[] = [];
  assert.equal((await openStore(dir, { SYSTEMIRAGIAN_KEYCHAIN: "file" }, exec, "linux", (l) => quiet.push(l))).kind, "file");
  assert.equal((await openStore(dir, { SYSTEMIRAGIAN_KEYCHAIN: "off" }, exec, "linux", (l) => quiet.push(l))).kind, "file");
  assert.equal(quiet.length, 0);
  await assert.rejects(openStore(dir, { SYSTEMIRAGIAN_KEYCHAIN: "bogus" }, exec, "linux"), (e: unknown) => e instanceof Refusal && e.code === "usage");
});

test("INK-R16/R17 macOS and Windows keychain stores put the secret on stdin, never argv", async () => {
  const secret = "tok_SECRETVALUE_123";
  const hex = Buffer.from(secret).toString("hex");
  const calls: { cmd: string; args: string[]; stdin?: string }[] = [];
  const mem = new Map<string, string>();
  const exec: Exec = async (cmd, args, stdin) => {
    calls.push({ cmd, args, stdin });
    if (cmd === "security" && args[0] === "-i") {
      const m = /-a (\S+) -w (\S+)/.exec(stdin ?? "");
      if (m) mem.set(m[1]!, m[2]!);
      return { code: 0, stdout: "" };
    }
    if (cmd === "security" && args[0] === "find-generic-password") {
      const v = mem.get(args[args.indexOf("-a") + 1]!);
      return v ? { code: 0, stdout: v + "\n" } : { code: 44, stdout: "" };
    }
    if (cmd === "security") return { code: 0, stdout: "" };
    const set = /\$h='([0-9a-f]+)'/.exec(stdin ?? "");
    if (set) mem.set("win", set[1]!);
    if ((stdin ?? "").includes("[InkCred]::Get('")) return { code: 0, stdout: mem.get("win") ?? "-" };
    if ((stdin ?? "").includes("[InkCred]::Del('")) return { code: 0, stdout: "ok" };
    return { code: 0, stdout: "" };
  };
  const mac = new MacKeychainStore(exec);
  await mac.set("account:h", secret);
  assert.equal(await mac.get("account:h"), secret);
  await mac.delete("account:h");
  const win = new WindowsCredStore(exec);
  await win.set("account:h", secret);
  assert.equal(await win.get("account:h"), secret);
  await win.delete("account:h");
  assert.ok(calls.length >= 6);
  for (const c of calls) {
    assert.ok(!c.args.join(" ").includes(secret) && !c.args.join(" ").includes(hex), "secret in argv");
  }
  assert.ok(calls.some((c) => c.stdin?.includes(hex)));
  await assert.rejects(mac.set("bad key;", "x"));
  assert.equal((await openStore("/nonexistent", {}, exec, "darwin")).kind, "keychain");
  assert.equal((await openStore("/nonexistent", {}, exec, "win32")).kind, "keychain");
});
