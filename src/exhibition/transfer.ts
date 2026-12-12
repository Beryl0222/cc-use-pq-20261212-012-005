import { type View } from "../intake/catalogue.js";
import { code, count, fields, language, MAX_AT, MAX_CLIP } from "../intake/entry.js";
import { hash, type Locator } from "../intake/frames.js";
import { checkReceipt, issue, parseReceipt } from "./receipts.js";
import type { Request } from "./playbill.js";

const MAX_SLATE = 40;
const MAX_PACKET = 6 * 1024 * 1024;
type Packed = { venue: string; content: ReturnType<typeof parseReceipt>[]; subtitles: Record<string, string>; checked: Set<string> };

function corresponding(x: Locator) {
  return `${x.source}/${x.from}/${x.until}/${x.sha}`;
}

export function slateRequests(raw: unknown): Request[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_SLATE) throw new RangeError("invalid number of planned screenings");
  return raw.map(item => {
    const row = fields(item, ["booth", "clip", "venue", "locale", "from", "until"]);
    const from = count(row.from, 0, MAX_CLIP - 1, "screening start");
    return { booth: code(row.booth), clip: code(row.clip), venue: code(row.venue), locale: language(row.locale),
      from, until: count(row.until, from + 1, MAX_CLIP, "screening end") };
  });
}

export function packageSlate(
  view: View, when: number, requests: Request[], budget: number,
) {
  count(budget, 1, MAX_PACKET, "delivery allowance");
  count(when, 0, MAX_AT, "delivery observation time");
  const selected = new Map<string, Packed>();
  const seen = new Set<string>();
  const outcomes = [];
  let total = 0;
  for (const wanted of requests) {
    const id = JSON.stringify(wanted);
    if (seen.has(id)) throw new RangeError("a screening window appears twice in the packet");
    seen.add(id);
    const check = issue(view, wanted, when);
    if (!check.issued) {
      outcomes.push({ request: wanted, delivered: false, charge: 0, because: check.reason });
      continue;
    }
    const venue = selected.get(wanted.venue) ?? { venue: wanted.venue, content: [], subtitles: {}, checked: new Set<string>() };
    const evidence = check.receipt.proof.filter(row => !venue.checked.has(corresponding(row)));
    const newSubtitle = !Object.hasOwn(venue.subtitles, check.receipt.textSha);
    const addition = evidence.reduce((sum, ref) => sum + ref.until - ref.from, 0)
      + (newSubtitle ? Buffer.byteLength(check.text) : 0);
    if (total + addition > budget) {
      outcomes.push({ request: wanted, delivered: false, charge: 0, because: "physical source and subtitle exceed allowance" });
      continue;
    }
    if (newSubtitle) venue.subtitles[check.receipt.textSha] = check.text;
    for (const ref of evidence) venue.checked.add(corresponding(ref));
    venue.content.push(check.receipt);
    selected.set(wanted.venue, venue);
    total += addition;
    outcomes.push({ request: wanted, delivered: true, charge: addition, because: null });
  }
  return { budget, total, unused: budget - total, outcomes,
    venues: Array.from(selected.values()).map(({ venue, content, subtitles }) => ({ venue, content, subtitles })) };
}

export async function verifySlate(packet: ReturnType<typeof packageSlate>, getView: (at: number) => View,
  verify: Parameters<typeof checkReceipt>[2]) {
  const seen = new Set<string>();
  const results = [];
  let bytes = 0;
  for (const venue of packet.venues) {
    if (seen.has(venue.venue)) throw new RangeError("packet repeats a screening venue");
    seen.add(venue.venue);
    const sources = new Map<string, Locator>();
    const subs = new Set<string>();
    const checks = [];
    for (const receipt of venue.content) {
      const parsed = parseReceipt(receipt);
      const text = venue.subtitles[parsed.textSha];
      if (typeof text !== "string" || hash(text) !== parsed.textSha || parsed.request.venue !== venue.venue) {
        checks.push({ ok: false as const, reason: "subtitle or venue differs from the signed playbill" });
        continue;
      }
      if (!subs.has(parsed.textSha)) bytes += Buffer.byteLength(text);
      subs.add(parsed.textSha);
      for (const ref of parsed.proof) sources.set(corresponding(ref), ref);
      checks.push(await checkReceipt(parsed, getView, verify));
    }
    if (Object.keys(venue.subtitles).some(name => !subs.has(name))) throw new RangeError("packet contains unreferenced subtitles");
    bytes += [...sources.values()].reduce((sum, ref) => sum + ref.until - ref.from, 0);
    if (bytes > packet.budget || bytes > MAX_PACKET) throw new RangeError("packet evidence is over the shipping allowance");
    results.push({ venue: venue.venue, checks });
  }
  return { ok: results.length > 0 && results.every(group => group.checks.length && group.checks.every(row => row.ok))
    && bytes === packet.total && packet.unused === packet.budget - bytes, bytes, results };
}
