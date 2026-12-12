import { orderProof, type View } from "../intake/catalogue.js";
import { code, count, language } from "../intake/entry.js";
import type { Locator } from "../intake/frames.js";
import { plan } from "./playbill.js";

type Totals = {
  ready: number;
  partial: number;
  pending: number;
  duration: number;
  approved: number;
  refs: Locator[];
};

function fresh(): Totals {
  return { ready: 0, partial: 0, pending: 0, duration: 0, approved: 0, refs: [] };
}

export function byBooth(view: View, venue: string, locale: string, limit: number) {
  code(venue);
  language(locale);
  count(limit, 1, 200, "booth report size");
  const groups = new Map<string, Totals>();
  const whole = fresh();
  for (const { body } of view.accepted) {
    if (body.type !== "clip") continue;
    const decided = plan(view, { booth: body.booth, clip: body.id, venue, locale, from: 0, until: body.duration }, 400);
    if (!decided.found) continue;
    const booth = groups.get(body.booth) ?? fresh();
    const state = decided.state === "complete" ? "ready" : decided.coverage > 0 ? "partial" : "pending";
    booth[state]++;
    whole[state]++;
    booth.duration += body.duration;
    whole.duration += body.duration;
    booth.approved += decided.coverage;
    whole.approved += decided.coverage;
    booth.refs.push(...decided.original, ...decided.showing.flatMap(row => row.proof));
    groups.set(body.booth, booth);
  }
  const size = groups.size;
  const rows = Array.from(groups).sort(([a], [b]) => a.localeCompare(b, "en")).slice(0, limit);
  const { refs: _omit, ...overview } = whole;
  return { venue, locale, size, total: overview, omitted: size - rows.length,
    groups: rows.map(([id, { refs, ...row }]) => ({ booth: id, ...row, refs: orderProof(refs) })) };
}

function sourcesTouched(points: Locator[]) {
  const grouped = new Map<string, { from: number; until: number }[]>();
  for (const point of orderProof(points)) {
    const current = grouped.get(point.source) ?? [];
    const end = current.at(-1);
    if (end && end.until >= point.from) end.until = Math.max(end.until, point.until);
    else current.push({ from: point.from, until: point.until });
    grouped.set(point.source, current);
  }
  return Array.from(grouped, ([source, pieces]) => ({ source, pieces,
    required: pieces.reduce((sum, item) => sum + item.until - item.from, 0) }));
}

export function venueSources(view: View, booth: string, venue: string, locale: string, maximum: number, allowance: number) {
  count(maximum, 1, 200, "source report size");
  count(allowance, 1, 8 * 1024 * 1024, "staging allowance");
  code(venue);
  language(locale);
  const collect: Locator[] = [];
  const clipped = [];
  let complete = 0;
  for (const { body } of view.list(booth, "clip")) {
    const review = plan(view, { booth, clip: body.id, venue, locale, from: 0, until: body.duration }, 400);
    if (!review.found) continue;
    if (review.state === "complete") {
      complete++;
      collect.push(...review.original, ...review.showing.flatMap(row => row.proof));
    } else {
      clipped.push({ clip: body.id, duration: body.duration, visible: review.coverage, capped: review.omitted > 0 });
    }
  }
  const needed = sourcesTouched(collect);
  const bytes = needed.reduce((sum, record) => sum + record.required, 0);
  return { booth, venue, locale, complete, held: clipped.slice(0, maximum), omittedHeld: Math.max(0, clipped.length - maximum),
    canStage: bytes <= allowance, bytes, allowance, sources: needed.slice(0, maximum), omittedSources: Math.max(0, needed.length - maximum) };
}

export function localeProof(view: View, booth: string, clipId: string, venue: string, locales: string[]) {
  if (!locales.length || locales.length > 20) throw new RangeError("invalid locale count");
  const tags = locales.map(language);
  if (new Set(tags).size !== tags.length) throw new RangeError("duplicated locale requested");
  const clip = view.find(booth, "clip", clipId);
  if (!clip) return { exists: false as const, reason: "clip not found" };
  const groups = [];
  const referred: Locator[] = [];
  for (const locale of tags) {
    const result = plan(view, { booth, clip: clipId, venue, locale, from: 0, until: clip.body.duration }, 400);
    if (!result.found) continue;
    const proof = orderProof([...result.original, ...result.showing.flatMap(row => row.proof)]);
    const bytes = sourcesTouched(proof).reduce((n, group) => n + group.required, 0);
    referred.push(...proof);
    groups.push({ locale, result: result.state, milliseconds: result.coverage, proof, bytes });
  }
  const material = sourcesTouched(referred);
  return { exists: true as const, clip: clipId, booth, venue, groups, material,
    sourceBytes: material.reduce((sum, row) => sum + row.required, 0) };
}
