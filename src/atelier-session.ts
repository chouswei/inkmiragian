import { AtelierError } from "./errors.js";

/**
 * INK-R66 to INK-R69. The local view server's copy of one Atelier session: the last session revision seen and a row cache that
 * graph view and score mode share. It calls changes and read only (INK-R46).
 *
 * An Atelier handle names one version of one row, and neither changes nor read gives a row id. So a delta that only creates rows
 * is added to the listing; a delta that updates or tombstones rows cannot say which cached handle it replaces, so the session is
 * listed again with changes (no reads) and every cached handle that is no longer listed is evicted. Only listed handles that are
 * not cached are read.
 */
export interface AtelierRefusal {
  code: string;
  reason?: string;
  nextAction?: string;
  stopPolling: boolean;
  backoffSeconds?: number;
}

export interface SessionRow {
  h: string;
  kind: string;
  text: string;
  rev: string;
  truncated: boolean;
  links: Array<{ type: string; to: string }>;
}

export interface SessionView {
  /** Live rows, oldest revision first. */
  rows: SessionRow[];
  lastRev?: string;
  latestSeq?: number;
  partial: boolean;
  partialReason?: string;
  refusal?: AtelierRefusal;
}

export interface AtelierCalls {
  call(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
}

export interface AtelierSession {
  /** One poll. A refusal is returned in the view, with the rows already cached; any other failure throws. */
  refresh(): Promise<SessionView>;
}

export interface AtelierSessionOptions {
  now?: () => number;
  /** Safety caps (INK-R66): live rows kept, and changes pages followed in one listing. */
  maxRows?: number;
  maxPages?: number;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const objects = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);

/** INK-R68: refusals that end polling, and the first back-off in seconds of those that slow it (doubled each time). */
const STOP = new Set(["denied", "access_ended", "ticket_expired"]);
const BACKOFF: Record<string, number> = { rate_limited: 30, unavailable: 40 };
const MAX_BACKOFF = 300;

export function createAtelierSession(atelier: AtelierCalls, sessionName: string, o: AtelierSessionOptions = {}): AtelierSession {
  const now = o.now ?? Date.now;
  const maxRows = o.maxRows ?? 2000;
  const maxPages = o.maxPages ?? 100;
  const base = { session: sessionName, botName: "inkmiragian" };

  /** Live handles of the session, as last listed. */
  let listing = new Map<string, { kind: string; rev: string }>();
  const cache = new Map<string, SessionRow>();
  let lastRev: string | undefined;
  let latestSeq: number | undefined;
  let pageCapped = false;
  let rowCapped = false;
  let stopped: AtelierRefusal | undefined;
  let waiting: { refusal: AtelierRefusal; until: number } | undefined;
  let backoffs = 0;

  /** INK-R66: changes from a revision, following more and next. */
  async function pages(since: string): Promise<{ entries: Obj[]; rev: string; capped: boolean }> {
    const entries: Obj[] = [];
    for (let n = 1; ; n++) {
      const r = await atelier.call("changes", { ...base, since, limit: 100 });
      entries.push(...objects(r.changes).filter((e) => typeof e.h === "string"));
      const rev = str(r.rev);
      if (/^\d+$/.test(rev)) latestSeq = Number(rev);
      if (r.more !== true) return { entries, rev, capped: false };
      const next = str(r.next);
      if (!next || next === since || n >= maxPages) return { entries, rev: next || since, capped: true };
      since = next;
    }
  }

  /** INK-R67, R69: brings the listing up to date and evicts what is gone. */
  async function sync(): Promise<void> {
    const since = lastRev;
    let got = await pages(since ?? "000000");
    let full = since === undefined;
    if (!full && got.entries.some((e) => e.op !== "created")) {
      got = await pages("000000");
      full = true;
    }
    const next = full ? new Map<string, { kind: string; rev: string }>() : new Map(listing);
    for (const e of got.entries) {
      if (e.op === "tombstoned") next.delete(str(e.h));
      else next.set(str(e.h), { kind: str(e.kind), rev: str(e.rev) });
    }
    if (full) rowCapped = false;
    if (next.size > maxRows) {
      rowCapped = true;
      const oldest = [...next].sort((a, b) => Number(a[1].rev) - Number(b[1].rev)).slice(0, next.size - maxRows);
      for (const [h] of oldest) next.delete(h);
    }
    listing = next;
    pageCapped = got.capped;
    lastRev = got.rev || undefined;
    const gone = new Set([...cache.keys()].filter((h) => !listing.has(h)));
    if (gone.size === 0) return;
    for (const h of gone) cache.delete(h);
    for (const row of cache.values()) row.links = row.links.filter((l) => !gone.has(l.to));
  }

  /** INK-R67: reads only listed handles that are not cached, at most 10 per call. */
  async function readMissing(): Promise<void> {
    const missing = [...listing.keys()].filter((h) => !cache.has(h));
    for (let i = 0; i < missing.length; i += 10) {
      const asked = missing.slice(i, i + 10);
      const got = objects((await atelier.call("read", { ...base, h: asked, edges: "full", maxChars: 32000 })).rows);
      asked.forEach((askedH, n) => {
        // Rows come back in the order asked; a row that moved on since it was listed carries its newer handle.
        const x = got.find((g) => g.h === askedH) ?? (got.length === asked.length ? got[n] : undefined);
        if (!x) return;
        const h = str(x.h);
        const listed = listing.get(askedH)!;
        if (h !== askedH) listing.delete(askedH);
        if (x.status === "tombstone") return void listing.delete(h);
        const row: SessionRow = {
          h,
          kind: str(x.kind) || listed.kind,
          text: str(x.text),
          rev: str(x.rev) || listed.rev,
          truncated: x.truncated === true,
          // INK-R69: edges come from the links read returns.
          links: objects(x.links).map((l) => ({ type: str(l.type), to: str(l.to) })),
        };
        listing.set(h, { kind: row.kind, rev: row.rev });
        cache.set(h, row);
        // A cached row that links here was read against the old handle: inbound names it, so its link moves without a re-read.
        for (const l of objects(x.inbound)) {
          const source = cache.get(str(l.from));
          if (source && !source.links.some((k) => k.type === str(l.type) && k.to === h)) source.links.push({ type: str(l.type), to: h });
        }
      });
    }
  }

  function view(refusal?: AtelierRefusal): SessionView {
    const reasons = [
      ...(pageCapped ? [`the listing stopped at the safety cap of ${maxPages} pages`] : []),
      ...(rowCapped ? [`only the newest ${maxRows} rows are kept`] : []),
      ...([...listing.keys()].some((h) => !cache.has(h)) ? ["some listed rows have not been read"] : []),
    ];
    return {
      rows: [...cache.values()].sort((a, b) => Number(a.rev) - Number(b.rev)).map((r) => ({ ...r, links: [...r.links] })),
      partial: reasons.length > 0,
      ...(reasons.length > 0 ? { partialReason: reasons.join("; ") } : {}),
      ...(lastRev !== undefined ? { lastRev } : {}),
      ...(latestSeq !== undefined ? { latestSeq } : {}),
      ...(refusal ? { refusal } : {}),
    };
  }

  /** INK-R68: the stop or back-off policy of a refusal. */
  function refused(e: AtelierError): SessionView {
    const refusal: AtelierRefusal = {
      code: e.code,
      stopPolling: STOP.has(e.code),
      ...(e.reason !== undefined ? { reason: e.reason } : {}),
      ...(e.nextAction !== undefined ? { nextAction: e.nextAction } : {}),
    };
    if (refusal.stopPolling) stopped = refusal;
    const first = BACKOFF[e.code];
    if (first !== undefined) {
      refusal.backoffSeconds = Math.min(first * 2 ** backoffs++, MAX_BACKOFF);
      waiting = { refusal, until: now() + refusal.backoffSeconds * 1000 };
    }
    // A revision the server no longer accepts: list from the start next time.
    if (e.code === "bad_request") lastRev = undefined;
    return view(refusal);
  }

  async function poll(): Promise<SessionView> {
    if (stopped) return view(stopped);
    if (waiting && now() < waiting.until) return view({ ...waiting.refusal, backoffSeconds: Math.ceil((waiting.until - now()) / 1000) });
    try {
      await sync();
      try {
        await readMissing();
      } catch (e) {
        if (!(e instanceof AtelierError && e.code === "handle_invalid")) throw e;
        // INK-R68: list the session once more for fresh handles, then read once more.
        lastRev = undefined;
        await sync();
        await readMissing();
      }
      waiting = undefined;
      backoffs = 0;
      return view();
    } catch (e) {
      if (e instanceof AtelierError) return refused(e);
      throw e;
    }
  }

  let chain: Promise<unknown> = Promise.resolve();
  return {
    refresh() {
      const p = chain.then(poll);
      chain = p.catch(() => {});
      return p;
    },
  };
}
