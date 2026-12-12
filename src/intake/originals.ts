import { constants, createReadStream } from "node:fs";
import { open, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { Catalogue } from "./catalogue.js";
import { code, count, event, fields } from "./entry.js";
import { hash, LineReader, MAX_SOURCE, type Locator } from "./frames.js";

const MAX_FILES = 24;
const MAX_TOTAL = 32 * 1024 * 1024;
type Fingerprint = { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint };
type Registered = { path: string; stat: Fingerprint };

function unchanged(a: Fingerprint, b: Fingerprint) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

function location(raw: unknown) {
  if (typeof raw !== "string" || !raw.length || Buffer.byteLength(raw) > 1024 || raw.includes("\0")) {
    throw new RangeError("invalid source path");
  }
  return resolve(raw);
}

async function sourcePlan(raw: unknown) {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_FILES) throw new RangeError("invalid source count");
  const planned = new Map<string, Registered>();
  const physical = new Set<string>();
  let available = MAX_TOTAL;
  for (const source of raw) {
    const item = fields(source, ["name", "path"]);
    const name = code(item.name);
    const path = location(item.path);
    const info = await stat(path, { bigint: true });
    const key = `${info.dev}/${info.ino}`;
    if (!info.isFile() || info.size > BigInt(Math.min(available, MAX_SOURCE))) throw new RangeError("source size or file type exceeds bounds");
    if (planned.has(name) || physical.has(key)) throw new RangeError("a source or physical file is repeated");
    physical.add(key);
    planned.set(name, { path, stat: info });
    available -= Number(info.size);
  }
  return planned;
}

export async function readJson(path: string, maximum = 1024 * 1024) {
  const file = await open(location(path), constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await file.stat({ bigint: true });
    if (!info.isFile() || info.size > BigInt(maximum)) throw new RangeError("document outside its read limit");
    const buffer = Buffer.alloc(Number(info.size));
    let position = 0;
    while (position < buffer.length) {
      const { bytesRead } = await file.read(buffer, position, buffer.length - position, position);
      if (!bytesRead) throw new RangeError("document ended before its advertised size");
      position += bytesRead;
    }
    if (!unchanged(info, await file.stat({ bigint: true }))) throw new RangeError("document changed during read");
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer)) as unknown;
  } finally {
    await file.close();
  }
}

export type ReadProof = (target: Locator) => Promise<boolean>;

export async function openArchive(raw: unknown, width: number) {
  count(width, 1, 65_536, "read width");
  const source = await sourcePlan(raw);
  const archive = new Catalogue();
  for (const [name, target] of source) {
    const handle = await open(target.path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      if (!unchanged(target.stat, await handle.stat({ bigint: true }))) throw new RangeError("source changed before intake");
      const lexer = new LineReader(name, event);
      const stream = createReadStream(target.path, { fd: handle.fd, autoClose: false, highWaterMark: width });
      for await (const chunk of stream) archive.add(lexer.write(chunk));
      archive.add(lexer.end());
      if (!unchanged(target.stat, await handle.stat({ bigint: true }))) throw new RangeError("source changed during intake");
    } finally {
      await handle.close();
    }
  }
  const verify: ReadProof = async reference => {
    const valid = source.get(reference.source);
    if (!valid || reference.from < 0 || reference.until <= reference.from || BigInt(reference.until) > valid.stat.size) return false;
    const file = await open(valid.path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      if (!unchanged(valid.stat, await file.stat({ bigint: true }))) return false;
      const slice = Buffer.alloc(reference.until - reference.from);
      let position = 0;
      while (position < slice.length) {
        const { bytesRead } = await file.read(slice, position, slice.length - position, reference.from + position);
        if (!bytesRead) return false;
        position += bytesRead;
      }
      return unchanged(valid.stat, await file.stat({ bigint: true })) && hash(slice) === reference.sha;
    } finally {
      await file.close();
    }
  };
  return { archive, verify };
}
