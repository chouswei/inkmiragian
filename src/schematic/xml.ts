import { Refusal } from "../errors.js";

/**
 * INK-R48 (xmlGuards). A small XML reader for the Eagle schematic subset. It resolves no DTD and no external entity:
 * a DOCTYPE is skipped unread, and only the five predefined entities and character references are decoded.
 * Anything it cannot read is refused as notXml.
 */
export interface XmlElement {
  name: string;
  attrs: Map<string, string>;
  children: XmlElement[];
  text: string;
}

export const XML_LIMITS = { depth: 64, elements: 500_000 } as const;

const NAME = /[A-Za-z_:][A-Za-z0-9_.:-]*/y;
const ATTR = /\s+([A-Za-z_:][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;
const PREDEFINED: ReadonlyMap<string, string> = new Map([["lt", "<"], ["gt", ">"], ["amp", "&"], ["quot", '"'], ["apos", "'"]]);

function bad(why: string): Refusal {
  return new Refusal("notXml", `not readable XML: ${why}`);
}

function decode(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&([^;&]{0,16})(;?)/g, (_m, ref: string, end: string) => {
    if (!end) throw bad("unterminated entity reference");
    const known = PREDEFINED.get(ref);
    if (known !== undefined) return known;
    const num = /^#(?:x([0-9a-fA-F]+)|([0-9]+))$/.exec(ref);
    if (!num) throw bad("entity references other than the predefined ones are not resolved");
    const code = num[1] ? parseInt(num[1], 16) : parseInt(num[2]!, 10);
    if (!(code > 0 && code <= 0x10ffff)) throw bad("bad character reference");
    return String.fromCodePoint(code);
  });
}

/** Index just after a DOCTYPE, honouring quotes and an internal subset. Nothing inside is interpreted. */
function skipDoctype(s: string, from: number): number {
  let brackets = 0;
  for (let i = from; i < s.length; i++) {
    const c = s[i]!;
    if (c === '"' || c === "'") {
      const end = s.indexOf(c, i + 1);
      if (end < 0) break;
      i = end;
    } else if (c === "[") brackets++;
    else if (c === "]") brackets--;
    else if (c === ">" && brackets <= 0) return i + 1;
  }
  throw bad("unterminated DOCTYPE");
}

function after(s: string, mark: string, from: number, what: string): number {
  const end = s.indexOf(mark, from);
  if (end < 0) throw bad(`unterminated ${what}`);
  return end + mark.length;
}

export function parseXml(source: string): XmlElement {
  const s = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  if (s.includes("\u0000")) throw bad("binary content");
  const stack: XmlElement[] = [];
  let root: XmlElement | null = null;
  let count = 0;
  let i = 0;
  const addText = (raw: string, literal: boolean): void => {
    const top = stack[stack.length - 1];
    if (top) top.text += literal ? raw : decode(raw);
    else if (raw.trim() !== "") throw bad("text outside the root element");
  };
  while (i < s.length) {
    const lt = s.indexOf("<", i);
    if (lt < 0) {
      addText(s.slice(i), false);
      break;
    }
    if (lt > i) addText(s.slice(i, lt), false);
    if (s.startsWith("<!--", lt)) i = after(s, "-->", lt + 4, "comment");
    else if (s.startsWith("<![CDATA[", lt)) {
      i = after(s, "]]>", lt + 9, "CDATA section");
      addText(s.slice(lt + 9, i - 3), true);
    } else if (s.startsWith("<?", lt)) i = after(s, "?>", lt + 2, "processing instruction");
    else if (s.startsWith("<!DOCTYPE", lt)) i = skipDoctype(s, lt + 9);
    else if (s.startsWith("</", lt)) {
      const end = after(s, ">", lt + 2, "end tag");
      const name = s.slice(lt + 2, end - 1).trim();
      const top = stack.pop();
      if (!top || top.name !== name) throw bad("mismatched end tag");
      i = end;
    } else {
      NAME.lastIndex = lt + 1;
      const m = NAME.exec(s);
      if (!m) throw bad("bad tag");
      const el: XmlElement = { name: m[0], attrs: new Map(), children: [], text: "" };
      let p = NAME.lastIndex;
      for (;;) {
        ATTR.lastIndex = p;
        const a = ATTR.exec(s);
        if (!a) break;
        if (el.attrs.has(a[1]!)) throw bad("duplicate attribute");
        el.attrs.set(a[1]!, decode(a[2] ?? a[3] ?? ""));
        p = ATTR.lastIndex;
      }
      while (p < s.length && /\s/.test(s[p]!)) p++;
      const selfClosing = s.startsWith("/>", p);
      if (!selfClosing && s[p] !== ">") throw bad("bad tag");
      i = p + (selfClosing ? 2 : 1);
      if (++count > XML_LIMITS.elements) throw bad("too many elements");
      const parent = stack[stack.length - 1];
      if (parent) parent.children.push(el);
      else if (root) throw bad("more than one root element");
      else root = el;
      if (!selfClosing) {
        stack.push(el);
        if (stack.length > XML_LIMITS.depth) throw bad("nested too deeply");
      }
    }
  }
  if (!root || stack.length > 0) throw bad("unterminated document");
  return root;
}

/** Direct children with a tag name. */
export function kids(el: XmlElement | undefined, name: string): XmlElement[] {
  return el ? el.children.filter((c) => c.name === name) : [];
}

export function kid(el: XmlElement | undefined, name: string): XmlElement | undefined {
  return el?.children.find((c) => c.name === name);
}

/** Every element reached by a path of child names. */
export function path(el: XmlElement | undefined, ...names: string[]): XmlElement[] {
  let at = el ? [el] : [];
  for (const n of names) at = at.flatMap((e) => kids(e, n));
  return at;
}
