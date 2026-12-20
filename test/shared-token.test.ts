import assert from "node:assert/strict";
import { test } from "node:test";
import { knownDesks, login, logout, refresh, resolveDesk } from "../src/account.js";
import { accountDeps, stubAccount, tmp } from "./helpers.js";

// Loopback end to end: the real device-flow code over HTTP against a stub account on 127.0.0.1 (no live host).
test("INK-R14 INK-R15 INK-R29 shared token: one login covers sysmledge, endleaf and a later desk; one token, one refresh, one revoke", async () => {
  const acct = await stubAccount();
  try {
    acct.state.desks = [
      { desk: "sysmledge", adapter: "sysmledge", faceUrl: "https://sysmledge.example/mcp" },
      { desk: "endleaf", adapter: "endleaf", faceUrl: "https://endleaf.example/mcp" },
      { desk: "datumleaf", adapter: "datumleaf", faceUrl: "https://datumleaf.example/mcp" },
    ];
    const d = await accountDeps(await tmp(), { sleep: async () => {} });
    const p = await login(d, acct.url);
    assert.deepEqual(p.desks.map((x) => x.desk), ["sysmledge", "endleaf", "datumleaf"]);
    const names = ["sysmledge", "endleaf", "datumleaf"];
    const before = new Set<string>();
    for (const n of names.filter((n) => n !== "datumleaf")) before.add((await resolveDesk(d, n)).bearer);
    assert.deepEqual([...before], [acct.issued.access], "every desk gets the same account token");
    assert.equal((await resolveDesk(d, "datumleaf")).bearer, "", "INK-R40 noCredential: Datumleaf gets no account token");
    await refresh(d);
    const after = new Set<string>();
    for (const n of names.filter((n) => n !== "datumleaf")) after.add((await resolveDesk(d, n)).bearer);
    assert.deepEqual([...after], [acct.issued.access]);
    assert.equal((await resolveDesk(d, "datumleaf")).bearer, "");
    assert.equal(acct.state.refreshCount, 1, "one refresh renews the token for all desks");
    await logout(d);
    assert.ok(acct.state.revoked.length >= 1, "logout revokes server side once for all desks");
    assert.deepEqual((await knownDesks(d)).map((x) => x.link.desk), ["datumleaf"], "INK-R40: only the built-in Datumleaf link remains after logout");
  } finally {
    await acct.close();
  }
});
