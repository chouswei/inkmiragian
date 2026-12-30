/**
 * INK-R79: reads only the format tag of a SolidCraft document, before SolidCraft is started. A `.sc` file is a ZIP
 * whose `document.json` carries `format`; a `.solidcraft` file is that JSON on its own. Nothing else is extracted and
 * no geometry is kept (INK-R81).
 */
import { inflateRawSync } from "node:zlib";
import { Refusal } from "../errors.js";

const MAX_DOCUMENT = 256 * 1024 * 1024;

const unknown = (why: string): Refusal => new Refusal("unknownFormatVersion", why);

/** The bytes of one ZIP entry, found through the central directory; stored and deflated entries only. */
function zipEntry(buf: Buffer, name: string): Buffer | null {
  let end = -1;
  for (let i = buf.length - 22; i >= 0 && i >= buf.length - 22 - 0xffff; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  for (let n = 0; n < count; n++) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== 0x02014b50) return null;
    const method = buf.readUInt16LE(at + 10);
    const size = buf.readUInt32LE(at + 20);
    const nameLength = buf.readUInt16LE(at + 28);
    const skip = buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    if (buf.toString("utf8", at + 46, at + 46 + nameLength) === name) {
      if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) return null;
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + size);
      if (method === 0) return data;
      if (method === 8) return inflateRawSync(data, { maxOutputLength: MAX_DOCUMENT });
      return null;
    }
    at += 46 + nameLength + skip;
  }
  return null;
}

/** The `format` tag, e.g. solidcraft/107. A file without a readable tag is refused. */
export function scFormat(bytes: Buffer): string {
  let format: unknown;
  try {
    const json = bytes.length >= 4 && bytes.readUInt32LE(0) === 0x04034b50 ? zipEntry(bytes, "document.json") : bytes;
    if (!json) throw unknown("the file has no readable document.json");
    format = (JSON.parse(json.toString("utf8")) as { format?: unknown } | null)?.format;
  } catch (e) {
    if (e instanceof Refusal) throw e;
    throw unknown("the file is not a readable SolidCraft document");
  }
  if (typeof format !== "string" || !/^[\x21-\x7e]{1,64}$/.test(format)) throw unknown("the file carries no SolidCraft format tag");
  return format;
}
