import { type View, orderProof } from "../intake/catalogue.js";
import { code, count, language } from "../intake/entry.js";
import type { Locator } from "../intake/frames.js";
import { parseReceipt } from "./receipts.js";
import { plan, type Request } from "./playbill.js";
import { intersect } from "../screening/timeline.js";

function key(ref: Locator) {
  return `${ref.source}/${ref.from}/${ref.until}`;
}

export function traceShowing(view: View, wanted: Request, point: number) {
  count(point, wanted.from, wanted.until - 1, "clip point");
  const show = plan(view, wanted, 400);
  if (!show.found) return { found: false as const, reason: show.reason };
  const usable = show.showing.find(row => row.from <= point && row.until > point);
  if (usable) {
    return { found: true as const, state: "approved" as const, point, segment: usable.segment, caption: usable.caption,
      permissions: usable.permits, evidence: orderProof([...show.original, ...usable.proof]) };
  }
  const at = { from: point, until: point + 1 };
  const timelines = show.sourceIssues.filter(row => intersect(row, at));
  const captions = show.subtitlingIssues.filter(row => intersect(row, at));
  const approvals = show.permissionIssues.filter(row => intersect(row.scope, at));
  return { found: true as const, state: "held" as const, point, timelines, captions, approvals,
    evidence: orderProof([...show.original, ...timelines.flatMap(row => row.proof), ...captions.flatMap(row => row.proof)]) };
}

export function compareReceipts(firstRaw: unknown, nextRaw: unknown, limit: number) {
  count(limit, 1, 200, "receipt difference limit");
  const first = parseReceipt(firstRaw);
  const next = parseReceipt(nextRaw);
  if (JSON.stringify(first.request) !== JSON.stringify(next.request)) {
    return { comparable: false as const, reason: "receipts refer to different showings" };
  }
  const older = new Map(first.proof.map(entry => [key(entry), entry]));
  const current = new Map(next.proof.map(entry => [key(entry), entry]));
  const dest = [];
  const totals = { same: 0, changed: 0, removed: 0, added: 0 };
  for (const id of [...new Set([...older.keys(), ...current.keys()])]) {
    const a = older.get(id);
    const b = current.get(id);
    const kind = !a ? "added" : !b ? "removed" : a.sha === b.sha ? "same" : "changed";
    totals[kind]++;
    if (kind !== "same" && dest.length < limit) dest.push({ id, kind, former: a ?? null, latter: b ?? null });
  }
  return { comparable: true as const, observationTimes: [first.at, next.at], counts: [first.captionCount, next.captionCount],
    sameText: first.textSha === next.textSha, totals, dest, omitted: totals.changed + totals.removed + totals.added - dest.length };
}

export function permissionsByVenue(view: View, booth: string, locale: string, limit: number) {
  code(booth);
  language(locale);
  count(limit, 1, 200, "venue result allowance");
  const counts = new Map<string, { open: number; closed: number; ignored: number; clips: Set<string>; proof: Locator[] }>();
  for (const { body, proof } of view.list(booth, "permit")) {
    if (!body.languages.includes(locale)) continue;
    const source = view.find(booth, "clip", body.clip);
    const result = counts.get(body.venue) ?? { open: 0, closed: 0, ignored: 0, clips: new Set<string>(), proof: [] };
    if (!source || source.body.owner !== body.authority || body.until > source.body.duration) {
      result.ignored++;
    } else {
      result[body.state]++;
      result.clips.add(body.clip);
      result.proof.push(...proof, ...source.proof);
    }
    counts.set(body.venue, result);
  }
  const ordered = Array.from(counts).sort(([a], [b]) => a.localeCompare(b, "en"));
  return { booth, locale, total: ordered.length, omitted: Math.max(0, ordered.length - limit),
    venues: ordered.slice(0, limit).map(([id, row]) => ({ id, open: row.open, closed: row.closed, ignored: row.ignored,
      clips: [...row.clips].sort(), proof: orderProof(row.proof) })) };
}

export function captionRegister(view: View, booth: string, clip: string, locale: string, limit: number) {
  const original = view.find(booth, "clip", clip);
  language(locale);
  count(limit, 1, 200, "caption list limit");
  if (!original) return { known: false as const, reason: "clip is unavailable" };
  const outcomes = { eligible: 0, unlinked: 0, outOfBounds: 0 };
  const rows = [];
  for (const item of view.list(booth, "cue")) {
    const cue = item.body;
    if (cue.clip !== clip || cue.language !== locale) continue;
    const segment = view.find(booth, "segment", cue.segment);
    const state = segment?.body.clip !== clip ? "unlinked"
      : cue.from < segment.body.from || Math.min(segment.body.until, original.body.duration) < cue.until ? "outOfBounds"
        : "eligible";
    outcomes[state]++;
    if (rows.length < limit) {
      rows.push({ cue: cue.id, segment: cue.segment, translator: cue.translator, from: cue.from, until: cue.until,
        state, observed: orderProof([...item.proof, ...(segment?.proof ?? [])]) });
    }
  }
  return { known: true as const, clip, locale, outcomes, rows,
    omitted: outcomes.eligible + outcomes.unlinked + outcomes.outOfBounds - rows.length };
}
