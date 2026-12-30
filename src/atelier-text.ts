/**
 * INK-R70, INK-R76. Turns an Atelier row's text into one short human line: the pipe-delimited "key: value" boilerplate and the
 * repeated kind and symphony prefixes are dropped. Callers scrub the text before it gets here and keep the raw text beside it.
 */

/** The server writes link segments ("part-of: r00000001") at the end of the first line; links carry the same edges. */
const EDGE_SEGMENT = /^(part-of|dep|depends-on|cites|replaces|task)\s*:\s*(r\d{8}[\s,]*)+$/i;

export const firstLineSegments = (text: string): string[] =>
  text.split("\n")[0]!.split("|").map((s) => s.trim()).filter((s) => s !== "" && !EDGE_SEGMENT.test(s));

/** Keys whose values are shown elsewhere (staff, measure, links) and so are left out of a summary. */
const DROPPED = /^(symphony|solo|movement|task|node|node id|part|part id|part-of|dep|depends-on|cites|replaces|by|scope)$/i;
/** Keys whose value reads on its own. */
const BARE = /^(title|goal|name|label|says|open|reason)$/i;
const KEY_VALUE = /^([A-Za-z][A-Za-z ._-]{0,24}?)\s*:\s*(.*)$/;

export const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

export function movementIn(value: string | undefined): number | undefined {
  const m = value === undefined ? null : /^\s*M?(\d{1,3})\b/i.exec(value);
  return m ? Number(m[1]) : undefined;
}

/** The value of the first "name: value" first-line segment with one of these names. */
export function segmentValue(text: string, ...names: string[]): string | undefined {
  for (const s of firstLineSegments(text)) {
    const m = KEY_VALUE.exec(s);
    if (m && m[2] !== "" && names.includes(m[1]!.toLowerCase())) return m[2];
  }
  return undefined;
}

/** The part a row names, for titles that need to say which part they are about. */
export function partRef(text: string): string | undefined {
  const named = /^(P\d{1,3})\b/.exec(segmentValue(text, "task", "node", "part", "part id") ?? "")?.[1];
  return named ?? firstLineSegments(text).find((s) => /^P\d{1,3}$/.test(s));
}

/** One line of at most `max` characters; empty when the row says nothing beyond its kind, symphony, part and movement. */
export function summarize(kind: string, text: string, max = 100): string {
  const symphony = segmentValue(text, "symphony");
  const said: string[] = [];
  const move: { from?: string; to?: string } = {};
  firstLineSegments(text).forEach((s, i) => {
    const word = s.toLowerCase();
    if (i === 0 && (word === kind.toLowerCase() || word === "brief" || word === "symphony")) return;
    if (word === symphony?.toLowerCase() || /^P\d{1,3}$/.test(s) || /^movement\s*:?\s*M?\d+(\s+of\s+\d+)?$/i.test(s)) return;
    // "symphony | <name> | ..." names its symphony in the second segment.
    if (i === 1 && /^symphony\s*\|/i.test(text)) return;
    const m = KEY_VALUE.exec(s);
    if (!m) return void said.push(s);
    const key = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (DROPPED.test(key) || value === "") return;
    if (kind === "move" && (key === "from" || key === "to")) return void (move[key] = value);
    said.push(BARE.test(key) && !/^none$/i.test(value) ? value : `${key} ${value}`);
  });
  if (move.from || move.to) said.unshift(`${move.from ?? "?"} → ${move.to ?? "?"}`);
  // A row whose words are all on later lines: the first plain one.
  const later = () => text.split("\n").slice(1).map((l) => l.trim()).find((l) => l !== "" && !l.includes("|") && !KEY_VALUE.test(l));
  return clip((said.join(", ") || (kind === "plan" ? "" : (later() ?? ""))).replace(/\s+/g, " "), max);
}

export type CloseOutcome = "open" | "awaitingMerge" | "closed";

/**
 * INK-R72. What a close row records: pending or ready to merge wins over a merged or closed word; a row that states neither is
 * left open.
 */
export function closeOutcome(text: string): CloseOutcome {
  const values = firstLineSegments(text).map((s) => {
    const m = KEY_VALUE.exec(s);
    // "PR https://..." is not a key and value: the colon belongs to the URL scheme.
    if (!m || /(^|\s)https?$/i.test(m[1]!.trim())) return s;
    return /^(pr|status|state|outcome|result|merge)$/i.test(m[1]!) ? m[2]! : "";
  });
  // "PR #12 merged" and "PR <url> pending" name the request before its outcome.
  const said = values.map((v) => v.replace(/^pr\s+((#\d+|https?:\/\/\S+)\s+)?/i, ""));
  if (said.some((v) => /^(pending\b|ready (to|for) merge|awaiting\b.{0,20}\bmerge)/i.test(v))) return "awaitingMerge";
  return said.some((v) => /^(merged|closed|killed|shipped|abandoned)\b/i.test(v)) ? "closed" : "open";
}
