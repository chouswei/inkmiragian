import { createServer } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

/**
 * A made-up Atelier face on 127.0.0.1 for the tests of INK-R46 and INK-R66 to INK-R69. As the real one: a handle names one
 * version of a row, changes pages oldest first, read answers in the order asked with links and inbound under current handles,
 * and a call to a non-shared session without a UserTicket is refused denied/no_ticket.
 */
export const TICKET = "made-up-read-ticket-000000";

export interface FakeRow {
  id: string;
  kind: string;
  text: string;
  links?: Array<{ type: string; to: string }>;
}
interface Stored extends FakeRow {
  born: string;
  rev: string;
  dead: boolean;
}
export interface Call {
  tool: string;
  args: Record<string, unknown>;
}

export async function fakeAtelier(initial: FakeRow[] = []) {
  const rows = new Map<string, Stored>();
  const calls: Call[] = [];
  const auth: Array<string | undefined> = [];
  const failures: Array<{ tool: string; error: Record<string, unknown> }> = [];
  let seq = 0;
  const bump = (): string => String(++seq).padStart(6, "0");
  const put = (row: FakeRow): void => {
    const rev = bump();
    rows.set(row.id, { ...row, born: rows.get(row.id)?.born ?? rev, rev, dead: false });
  };
  const tombstone = (id: string): void => void Object.assign(rows.get(id)!, { dead: true, rev: bump() });
  for (const r of initial) put(r);
  const handle = (id: string): string => `h_${id}_${rows.get(id)!.rev}`;
  const idOf = (h: string): string | undefined => /^h_(.+)_\d{6}$/.exec(h)?.[1];
  const title = (r: Stored): string => r.text.split("\n")[0]!.slice(0, 60);

  const out = (v: unknown, isError = false) => ({ content: [{ type: "text" as const, text: JSON.stringify(v) }], ...(isError ? { isError } : {}) });
  const refusal = (error: Record<string, unknown>) => out({ ok: false, error }, true);

  const changes = (a: Record<string, unknown>) => {
    const since = String(a.since ?? "000000");
    const limit = Math.min(Number(a.limit ?? 25), 100);
    const later = [...rows.values()].filter((r) => r.rev > since).sort((x, y) => x.rev.localeCompare(y.rev));
    const page = later.slice(0, limit);
    const more = later.length > page.length;
    const rev = String(seq).padStart(6, "0");
    const entries = page.map((r) => ({ op: r.dead ? "tombstoned" : r.born > since ? "created" : "updated", h: handle(r.id), kind: r.kind, title: title(r), rev: r.rev }));
    return out({ ok: true, rev, more, next: more ? page[page.length - 1]!.rev : rev, changes: entries });
  };

  const read = (a: Record<string, unknown>) => {
    const asked = a.h as string[];
    if (asked.length > 10) return refusal({ code: "too_large", message: "too many handles", nextAction: "read at most 10 handles" });
    if (asked.some((h) => !rows.has(idOf(h) ?? ""))) return refusal({ code: "handle_invalid", message: "bad handle", nextAction: "list again" });
    const got = asked.map((h) => {
      const r = rows.get(idOf(h)!)!;
      const links = (r.links ?? []).filter((l) => rows.has(l.to)).map((l) => ({ type: l.type, to: handle(l.to), title: title(rows.get(l.to)!) }));
      const inbound = [...rows.values()].flatMap((s) => (s.dead ? [] : (s.links ?? []).filter((l) => l.to === r.id).map((l) => ({ type: l.type, from: handle(s.id), title: title(s) }))));
      return { h: handle(r.id), kind: r.kind, status: r.dead ? "tombstone" : "open", text: r.text, truncated: false, rev: r.rev, links, inbound };
    });
    return out({ ok: true, rev: String(seq).padStart(6, "0"), rows: got });
  };

  const mk = (): McpServer => {
    const s = new McpServer({ name: "fake-atelier", version: "0" });
    const any = { session: z.any(), botName: z.any(), ticket: z.any(), since: z.any(), q: z.any(), limit: z.any(), h: z.any(), edges: z.any(), maxChars: z.any(), from: z.any(), ops: z.any() };
    for (const tool of ["changes", "read", "search", "traverse", "write"]) {
      s.registerTool(tool, { inputSchema: any }, async (a: Record<string, unknown>) => {
        calls.push({ tool, args: a });
        if (a.session !== "shared" && a.ticket !== TICKET) {
          return refusal({ code: "denied", message: "denied", reason: a.ticket === undefined ? "no_ticket" : "ticket_not_recognised", nextAction: "ask owner to confirm your credential" });
        }
        const at = failures.findIndex((f) => f.tool === tool);
        if (at >= 0) return refusal(failures.splice(at, 1)[0]!.error);
        return tool === "changes" ? changes(a) : tool === "read" ? read(a) : out({ ok: true });
      });
    }
    return s;
  };

  const server = createServer(async (req, res) => {
    const c: Buffer[] = [];
    for await (const x of req) c.push(x as Buffer);
    const raw = Buffer.concat(c).toString("utf8");
    auth.push(req.headers.authorization);
    const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => void t.close());
    await mk().connect(t);
    await t.handleRequest(req, res, raw ? JSON.parse(raw) : undefined);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    calls,
    auth,
    put,
    tombstone,
    handle,
    /** The next call of this tool is refused with this error. */
    fail: (tool: string, error: Record<string, unknown>): void => void failures.push({ tool, error }),
    of: (tool: string): Call[] => calls.filter((c) => c.tool === tool),
    close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))),
  };
}
