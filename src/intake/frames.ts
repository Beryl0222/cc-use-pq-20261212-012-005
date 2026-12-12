import { createHash } from "node:crypto";

export const MAX_LINE = 32 * 1024;
export const MAX_SOURCE = 8 * 1024 * 1024;
export type Locator = { source: string; from: number; until: number; sha: string };
export type Frame<T> =
  | { at: Locator; kind: "record"; body: T }
  | { at: Locator; kind: "diagnostic"; reason: string };

export function hash(data: Uint8Array | string) {
  return createHash("sha256").update(data).digest("hex");
}

export class LineReader<T> {
  private readonly line = new Uint8Array(MAX_LINE);
  private readonly decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  private used = 0;
  private seen = 0;
  private start = 0;
  private ended = false;
  private digest = createHash("sha256");
  constructor(readonly source: string, private readonly validate: (value: unknown) => T) {}

  private finishLine(terminated: boolean): Frame<T> | null {
    const at = { source: this.source, from: this.start, until: this.seen, sha: this.digest.digest("hex") };
    this.digest = createHash("sha256");
    this.start = this.seen;
    const len = this.used - Number(terminated);
    const diagnose = (reason: string): Frame<T> => ({ at, kind: "diagnostic", reason });
    this.used = 0;
    if (len > MAX_LINE - Number(terminated)) return diagnose("physical record exceeds the line allowance");
    if (!terminated) return diagnose("source ended before the record was closed");
    const body = this.line.subarray(0, len - Number(this.line[len - 1] === 13));
    if (!body.length) return null;
    try {
      const parsed: unknown = JSON.parse(this.decoder.decode(body));
      return { at, kind: "record", body: this.validate(parsed) };
    } catch (error) {
      if (!(error instanceof TypeError || error instanceof SyntaxError || error instanceof RangeError)) throw error;
      return diagnose(error.message);
    }
  }

  write(chunk: Uint8Array) {
    if (this.ended) throw new RangeError("source is already closed");
    if (this.seen + chunk.byteLength > MAX_SOURCE) throw new RangeError("source exceeds the byte allowance");
    const out: Frame<T>[] = [];
    let segment = 0;
    for (let i = 0; i < chunk.byteLength; i++) {
      if (chunk[i] !== 10) continue;
      this.append(chunk.subarray(segment, i + 1));
      const complete = this.finishLine(true);
      if (complete) out.push(complete);
      segment = i + 1;
    }
    this.append(chunk.subarray(segment));
    return out;
  }

  private append(input: Uint8Array) {
    if (!input.length) return;
    const available = Math.max(0, this.line.length - this.used);
    this.line.set(input.subarray(0, available), Math.min(this.used, this.line.length));
    this.digest.update(input);
    this.used += input.length;
    this.seen += input.length;
  }

  end() {
    if (this.ended) return [];
    this.ended = true;
    const tail = this.used ? this.finishLine(false) : null;
    return tail ? [tail] : [];
  }
}
