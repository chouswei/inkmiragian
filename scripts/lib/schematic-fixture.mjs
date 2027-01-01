// INK-R141, INK-R142: the large schematic fixture, built from the two-sheet one by repeating its sheets. Each copy gets
// its own part and net names, so the result is one schematic with 2 x `copies` sheets. Synthetic data only.

const between = (text, open, close) => {
  const start = text.indexOf(open);
  const end = text.indexOf(close);
  if (start < 0 || end < 0) throw new Error(`the base schematic has no ${open} ... ${close}`);
  return { head: text.slice(0, start + open.length), inner: text.slice(start + open.length, end), tail: text.slice(end) };
};

export function repeatSchematic(base, copies) {
  const parts = between(base, "<parts>", "</parts>");
  const sheets = between(parts.tail, "<sheets>", "</sheets>");
  const each = (inner) =>
    Array.from({ length: copies }, (_, i) =>
      inner.replace(/(<part name="|\bpart="|<net name=")([^"]+)"/g, (_m, lead, name) => `${lead}${name}_${i + 1}"`),
    ).join("");
  return parts.head + each(parts.inner) + sheets.head + each(sheets.inner) + sheets.tail;
}
