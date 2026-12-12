import { orderProof, type View } from "../intake/catalogue.js";
import { count } from "../intake/entry.js";
import type { Locator } from "../intake/frames.js";
import { captions, type TextSlice } from "../screening/captions.js";
import { rights } from "../screening/rights.js";
import { chapterList, gaps, intersect, requested, timeline, type Range } from "../screening/timeline.js";

export type Request = Range & { booth: string; clip: string; venue: string; locale: string };
export type Showing = Range & { caption: string; text: string; segment: string; permits: string[]; proof: Locator[] };

export function plan(view: View, request: Request, limit: number) {
  count(limit, 1, 400, "program entry limit");
  requested(request.from, request.until);
  const source = timeline(view, request.booth, request.clip, request);
  if (!source.found) return { found: false as const, reason: source.reason };
  const language = captions(view, request.booth, request.clip, request.locale, request, source.verified);
  const permission = rights(view, source.original, request.venue, request.locale, request);
  const showing: Showing[] = [];
  const withheld: { scope: Range; id: string; reason: string }[] = [];
  let interval = 0;
  for (const line of language.text) {
    while (permission.intervals[interval]?.until <= line.from) interval++;
    for (let cursor = interval; cursor < permission.intervals.length; cursor++) {
      const decision = permission.intervals[cursor];
      if (decision.from >= line.until) break;
      const scope = intersect(line, decision);
      if (!scope) continue;
      if (decision.state === "held") {
        withheld.push({ scope, id: line.id, reason: decision.reason! });
      } else {
        showing.push({ ...scope, caption: line.id, text: line.words, segment: line.segment, permits: decision.permits,
          proof: orderProof([...line.proof, ...decision.proof]) });
      }
    }
  }
  const missing = gaps(request, showing);
  const coverage = showing.reduce((total, row) => total + row.until - row.from, 0);
  const shown = showing.slice(0, limit);
  return {
    found: true as const,
    request, name: source.original.title,
    state: missing.length || showing.length > limit ? "partial" as const : "complete" as const,
    coverage, showing: shown, count: showing.length, omitted: showing.length - shown.length, missing,
    sourceIssues: source.problems, subtitlingIssues: language.findings, permissionIssues: withheld,
    unqualifiedPermission: permission.ignored,
    chapters: chapterList(view, source.original, request, Math.min(limit, 200)),
    original: source.originalProof,
  };
}

export function difference(before: View, after: View, request: Request, limit: number) {
  const prior = plan(before, request, 400);
  const next = plan(after, request, 400);
  if (!prior.found || !next.found) return { comparable: false as const, before: prior.found, after: next.found };
  if (prior.omitted || next.omitted) throw new RangeError("narrow the observation window before comparing");
  count(limit, 1, 200, "comparison limit");
  const keyed = (row: Showing) => `${row.from}/${row.until}/${row.caption}`;
  const old = new Map(prior.showing.map(row => [keyed(row), row]));
  const current = new Map(next.showing.map(row => [keyed(row), row]));
  const changed = [];
  const counts = { missing: 0, added: 0, amended: 0, same: 0 };
  for (const key of [...new Set([...old.keys(), ...current.keys()])]) {
    const a = old.get(key);
    const b = current.get(key);
    const status = !a ? "added" : !b ? "missing" : a.text !== b.text || JSON.stringify(a.permits) !== JSON.stringify(b.permits)
      ? "amended" : "same";
    counts[status]++;
    if (status !== "same" && changed.length < limit) changed.push({ key, status, before: a ?? null, after: b ?? null });
  }
  return { comparable: true as const, coverage: [prior.coverage, next.coverage], counts, changed,
    omitted: counts.missing + counts.added + counts.amended - changed.length };
}

export function subtitles(rows: Pick<TextSlice, "from" | "until">[] & { length: number }, words: (index: number) => string) {
  function time(ms: number) {
    const part = [
      Math.trunc(ms / 3_600_000),
      Math.trunc(ms / 60_000) % 60,
      Math.trunc(ms / 1000) % 60,
    ].map(x => String(x).padStart(2, "0")).join(":");
    return part + "." + String(ms % 1000).padStart(3, "0");
  }
  const escaped = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  let previous = 0;
  for (const row of rows) {
    requested(row.from, row.until);
    if (row.from < previous) throw new RangeError("subtitle timestamps overlap or are out of order");
    previous = row.until;
  }
  return "WEBVTT\n\n" + rows.map((row, index) => [`${time(row.from)} --> ${time(row.until)}`, escaped(words(index))].join("\n")).join("\n\n") + "\n";
}
