// INK-R23, INK-R34. Store-method zip helpers, ported from SysMLEdge src/ssot/zip.ts (zipStore, isZipBuffer, unzipStore).
// The SysMLEdge adapter reads the desk export (exportDesk) with these; no dependency is needed.
function crc32(buf: Buffer): number {
  let c = ~0 >>> 0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}

/** Fixed entry time (1980-01-01 00:00), so the same files always give the same zip bytes. */
const TIME = 0;
const DATE = (0 << 9) | (1 << 5) | 1;

export function zipStore(files: { name: string; data: Buffer }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, "utf8");
    const crc = crc32(f.data);
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(TIME, 10);
    local.writeUInt16LE(DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(f.data.length, 18);
    local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    locals.push(local, f.data);
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4, 30);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    centrals.push(central);
    offset += local.length + f.data.length;
  }
  const centralDir = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralDir, eocd]);
}

export function isZipBuffer(buf: Buffer): boolean {
  return buf.length >= 22 && buf.readUInt32LE(buf.length - 22) === 0x06054b50;
}

/** Unpack a store-method zip. Rejects compressed or path-escaping entries. Empty zip returns []. */
export function unzipStore(buf: Buffer): { name: string; data: Buffer }[] {
  if (!isZipBuffer(buf)) throw new Error("not a zip (missing EOCD)");
  const files: { name: string; data: Buffer }[] = [];
  let offset = 0;
  while (offset + 30 <= buf.length) {
    const sig = buf.readUInt32LE(offset);
    if (sig === 0x02014b50 || sig === 0x06054b50) break;
    if (sig !== 0x04034b50) throw new Error("zip local header missing; not a store zip");
    if (buf.readUInt16LE(offset + 8) !== 0) throw new Error("zip is compressed; only store-method zips are read");
    const size = buf.readUInt32LE(offset + 18);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const dataEnd = dataStart + size;
    if (dataEnd > buf.length) throw new Error("zip entry truncated");
    const name = buf.subarray(nameStart, nameStart + nameLen).toString("utf8");
    if (!name || name.startsWith("/") || name.includes("\\") || name.split("/").includes("..")) {
      throw new Error(`zip entry name is not a safe relative path: ${name}`);
    }
    files.push({ name, data: Buffer.from(buf.subarray(dataStart, dataEnd)) });
    offset = dataEnd;
  }
  return files;
}
