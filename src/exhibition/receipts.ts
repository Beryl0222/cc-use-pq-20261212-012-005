import { type View, orderProof } from "../intake/catalogue.js";
import { code, count, fields, language, MAX_AT, MAX_CLIP } from "../intake/entry.js";
import { hash, MAX_SOURCE, type Locator } from "../intake/frames.js";
import type { ReadProof } from "../intake/originals.js";
import { plan, subtitles, type Request } from "./playbill.js";
import { requested } from "../screening/timeline.js";

const MAX_REFERENCES = 1500;
const MAX_PROOF_BYTES = 2 * 1024 * 1024;
type Stamp = { schema: "EXHIBITION-SCREENING-1"; at: number; request: Request; captionCount: number; textSha: string; proof: Locator[] };
type Receipt = Stamp & { stamp: string };

function requestFrom(data: unknown): Request {
  const row = fields(data, ["booth", "clip", "venue", "locale", "from", "until"]);
  const from = count(row.from, 0, MAX_CLIP - 1, "window start");
  const until = count(row.until, from + 1, MAX_CLIP, "window end");
  return { booth: code(row.booth), clip: code(row.clip), venue: code(row.venue), locale: language(row.locale), ...requested(from, until) };
}

function digest(raw: unknown) {
  if (typeof raw !== "string" || !/^[a-f0-9]{64}$/.test(raw)) throw new RangeError("invalid SHA-256 value");
  return raw;
}

function proofFrom(raw: unknown) {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_REFERENCES) throw new RangeError("invalid number of source references");
  let bytes = 0;
  const result = raw.map(item => {
    const row = fields(item, ["source", "from", "until", "sha"]);
    const source = code(row.source);
    const from = count(row.from, 0, MAX_SOURCE - 1, "proof start");
    const until = count(row.until, from + 1, MAX_SOURCE, "proof end");
    bytes += until - from;
    return { source, from, until, sha: digest(row.sha) };
  });
  const ordered = orderProof(result);
  if (bytes > MAX_PROOF_BYTES || ordered.length !== result.length || ordered.some((entry, i) => entry !== result[i])) {
    throw new RangeError("source references are unordered, repeated or too large");
  }
  return result;
}

export function parseReceipt(raw: unknown): Receipt {
  const row = fields(raw, ["schema", "at", "request", "captionCount", "textSha", "proof", "stamp"]);
  if (row.schema !== "EXHIBITION-SCREENING-1") throw new RangeError("unsupported playbill receipt");
  const body: Stamp = { schema: row.schema, at: count(row.at, 0, MAX_AT, "observation time"), request: requestFrom(row.request),
    captionCount: count(row.captionCount, 1, 400, "approved cues"), textSha: digest(row.textSha), proof: proofFrom(row.proof) };
  const stamp = digest(row.stamp);
  if (stamp !== hash(JSON.stringify(body))) throw new RangeError("playbill receipt contents differ");
  return { ...body, stamp };
}

export function issue(view: View, input: Request, at: number) {
  count(at, 0, MAX_AT, "observation time");
  const request = requestFrom(input);
  const report = plan(view, request, 400);
  if (!report.found) return { issued: false as const, reason: report.reason };
  if (report.state !== "complete") return { issued: false as const, reason: "screening window lacks complete approval", missing: report.missing };
  const text = subtitles(report.showing, index => report.showing[index].text);
  const proof = orderProof([...report.original, ...report.showing.flatMap(row => row.proof)]);
  if (proof.length > MAX_REFERENCES || proof.reduce((sum, row) => sum + row.until - row.from, 0) > MAX_PROOF_BYTES) {
    return { issued: false as const, reason: "showing evidence exceeds the receipt allowance" };
  }
  const body: Stamp = { schema: "EXHIBITION-SCREENING-1", at, request, captionCount: report.count, textSha: hash(text), proof };
  return { issued: true as const, receipt: { ...body, stamp: hash(JSON.stringify(body)) }, text };
}

export async function checkReceipt(raw: unknown, at: (when: number) => View, verify: ReadProof) {
  let expected;
  try {
    expected = parseReceipt(raw);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return { ok: false as const, reason: error.message };
  }
  for (const peer of expected.proof) {
    if (!await verify(peer)) return { ok: false as const, reason: "physical source no longer matches", source: peer };
  }
  const current = issue(at(expected.at), expected.request, expected.at);
  if (!current.issued || current.receipt.stamp !== expected.stamp) {
    return { ok: false as const, reason: "showing decision differs at its original observation time" };
  }
  return { ok: true as const, captionCount: expected.captionCount, textSha: expected.textSha, window: expected.request };
}
