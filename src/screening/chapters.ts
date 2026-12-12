import { orderProof, type View } from "../intake/catalogue.js";
import { code, count, language } from "../intake/entry.js";
import { plan } from "../exhibition/playbill.js";
import { intersect, type Range } from "./timeline.js";
import type { Locator } from "../intake/frames.js";

export function chapters(view: View, booth: string, clip: string, venue: string, locale: string, maximum: number) {
  code(booth);
  code(clip);
  code(venue);
  language(locale);
  count(maximum, 1, 200, "maximum chapter rows");
  const version = view.find(booth, "clip", clip);
  if (!version) return { available: false as const, reason: "clip unavailable" };
  const expected = version.body.duration;
  const overall = plan(view, { booth, clip, venue, locale, from: 0, until: expected }, 400);
  if (!overall.found || overall.omitted) {
    return { available: false as const, reason: "narrow the clip before building chapter coverage" };
  }
  const entries = [];
  let overlap = 0;
  for (const { body, proof } of view.list(booth, "heading")) {
    if (body.clip !== clip || body.until > expected) continue;
    const span = { from: body.from, until: body.until };
    const ranges = [];
    const sources: Locator[] = [...proof];
    for (const cue of overall.showing) {
      const range = intersect(cue, span);
      if (!range) continue;
      ranges.push(range);
      sources.push(...cue.proof);
    }
    const covered = ranges.reduce((sum, x) => sum + x.until - x.from, 0);
    const duration = body.until - body.from;
    entries.push({ chapter: body.id, label: body.label, ...span, duration, covered, missing: duration - covered,
      approved: duration === covered, sources: orderProof(sources) });
  }
  entries.sort((a, b) => a.from - b.from || a.until - b.until || a.chapter.localeCompare(b.chapter, "en"));
  let prior = 0;
  for (const entry of entries) {
    overlap += Math.max(0, Math.min(entry.until, prior) - entry.from);
    prior = Math.max(prior, entry.until);
  }
  return { available: true as const, booth, clip, venue, locale, chapters: entries.slice(0, maximum),
    number: entries.length, omitted: Math.max(0, entries.length - maximum), duplicateHeadingMilliseconds: overlap };
}

export function venueConflicts(view: View, booth: string, venue: string, locale: string, maximum: number) {
  code(booth);
  code(venue);
  language(locale);
  count(maximum, 1, 200, "maximum conflicts");
  const clips = view.list(booth, "clip");
  const counts = { timeline: 0, captions: 0, permissions: 0, ready: 0 };
  const evidence = [];
  for (const { body } of clips) {
    const viewItem = plan(view, { booth, clip: body.id, venue, locale, from: 0, until: body.duration }, 400);
    if (!viewItem.found) continue;
    const lots: Array<{ category: "timeline" | "captions" | "permissions"; range: Range; reason: string; affected: string[] }> = [
      ...viewItem.sourceIssues.map(issue => ({ category: "timeline" as const, range: { from: issue.from, until: issue.until },
        reason: issue.reason, affected: issue.objects })),
      ...viewItem.subtitlingIssues.map(issue => ({ category: "captions" as const, range: { from: issue.from, until: issue.until },
        reason: issue.reason, affected: issue.objects })),
      ...viewItem.permissionIssues.map(issue => ({ category: "permissions" as const, range: issue.scope, reason: issue.reason, affected: [issue.id] })),
    ];
    if (viewItem.state === "complete") counts.ready++;
    for (const verdict of lots) {
      counts[verdict.category]++;
      if (evidence.length < maximum) evidence.push({ clip: body.id, ...verdict });
    }
  }
  const total = counts.timeline + counts.captions + counts.permissions;
  return { booth, venue, locale, counts, evidence, omitted: total - evidence.length };
}
