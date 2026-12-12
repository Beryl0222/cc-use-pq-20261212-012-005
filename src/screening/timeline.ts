import { type View, orderProof } from "../intake/catalogue.js";
import { count, code, MAX_CLIP, type Clip } from "../intake/entry.js";
import type { Locator } from "../intake/frames.js";

export type Range = { from: number; until: number };
export type Portion = Range & { segment: string; token: string; language: string; proof: Locator[] };
export type Finding = Range & { reason: string; objects: string[]; proof: Locator[] };

export function inside(a: Range, b: Range) {
  return a.from >= b.from && a.until <= b.until;
}

export function intersect(a: Range, b: Range) {
  const from = Math.max(a.from, b.from);
  const until = Math.min(a.until, b.until);
  return from < until ? { from, until } : null;
}

export function requested(from: number, until: number) {
  count(from, 0, MAX_CLIP - 1, "window start");
  count(until, from + 1, MAX_CLIP, "window end");
  return { from, until };
}

export function gaps(inside: Range, coverage: Range[]) {
  const missing: Range[] = [];
  let start = inside.from;
  for (const row of coverage.toSorted((a, b) => a.from - b.from || b.until - a.until)) {
    const effective = intersect(inside, row);
    if (!effective) continue;
    if (effective.from > start) missing.push({ from: start, until: effective.from });
    start = Math.max(start, effective.until);
  }
  if (start < inside.until) missing.push({ from: start, until: inside.until });
  return missing;
}

export function timeline(view: View, booth: string, clip: string, window: Range) {
  code(clip);
  const original = view.find(booth, "clip", clip);
  if (!original) return { found: false as const, reason: "clip is unavailable in this booth" };
  const bounds = { from: 0, until: original.body.duration };
  if (!inside(window, bounds)) return { found: false as const, reason: "requested window exceeds the clip" };
  const holdings = view.list(booth, "segment").filter(row => row.body.clip === clip);
  const problems: Finding[] = [];
  const segments: Portion[] = [];
  for (const { body, proof } of holdings) {
    const used = intersect(window, body);
    if (!used) continue;
    if (!inside(body, bounds)) {
      problems.push({ ...used, reason: "segment lies outside the original duration", objects: [body.id], proof });
      continue;
    }
    segments.push({ ...used, segment: body.id, token: body.token, language: body.language, proof });
  }
  const points = new Set([window.from, window.until]);
  for (const item of segments) {
    points.add(item.from);
    points.add(item.until);
  }
  const starts = new Map<number, Portion[]>();
  const ends = new Map<number, Portion[]>();
  for (const item of segments) {
    const group = starts.get(item.from) ?? [];
    group.push(item);
    starts.set(item.from, group);
    const end = ends.get(item.until) ?? [];
    end.push(item);
    ends.set(item.until, end);
  }
  const ordered = [...points].sort((a, b) => a - b);
  const active = new Map<string, Portion>();
  const verified: Portion[] = [];
  for (let i = 0; i + 1 < ordered.length; i++) {
    const from = ordered[i];
    const until = ordered[i + 1];
    for (const row of ends.get(from) ?? []) active.delete(row.segment);
    for (const row of starts.get(from) ?? []) active.set(row.segment, row);
    const only = active.values().next().value;
    if (active.size === 1 && only) {
      const prior = verified.at(-1);
      if (prior?.segment === only.segment && prior.until === from) prior.until = until;
      else verified.push({ ...only, from, until });
    } else if (active.size) {
      const candidates = [...active.values()];
      problems.push({ from, until, reason: "multiple original segments claim this time", objects: candidates.map(x => x.segment).sort(),
        proof: orderProof(candidates.flatMap(x => x.proof)) });
    } else {
      problems.push({ from, until, reason: "source segment missing", objects: [], proof: [] });
    }
  }
  return { found: true as const, original: original.body, originalProof: original.proof, verified, problems };
}

export function chapterList(view: View, clip: Clip, request: Range, limit: number) {
  count(limit, 1, 200, "chapter maximum");
  const validated = [];
  const bad = [];
  for (const { body, proof } of view.list(clip.booth, "heading")) {
    if (body.clip !== clip.id) continue;
    const truncated = intersect(request, body);
    if (!truncated) continue;
    if (body.until > clip.duration) {
      bad.push({ id: body.id, reason: "heading exceeds clip duration", proof });
    } else {
      validated.push({ ...truncated, id: body.id, label: body.label, proof });
    }
  }
  validated.sort((a, b) => a.from - b.from || a.until - b.until || a.id.localeCompare(b.id, "en"));
  return { visible: validated.slice(0, limit), omitted: Math.max(0, validated.length - limit), invalid: bad };
}
