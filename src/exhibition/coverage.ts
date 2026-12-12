import { orderProof, type View } from "../intake/catalogue.js";
import { code, count, language } from "../intake/entry.js";
import type { Locator } from "../intake/frames.js";
import { plan, type Request } from "./playbill.js";
import { gaps, intersect, type Range } from "../screening/timeline.js";

type Entry = { locale: string; state: string; covered: number; missing: Range[]; view: ReturnType<typeof plan> };

function set(raw: readonly string[]) {
  if (!raw.length || raw.length > 20) throw new RangeError("expected one to twenty language tags");
  const tags = raw.map(language);
  if (new Set(tags).size !== tags.length) throw new RangeError("language tags must be distinct");
  return tags;
}

export function translatedCoverage(view: View, req: Omit<Request, "locale">, locales: readonly string[], max: number) {
  count(max, 1, 100, "multilingual coverage result limit");
  const codes = set(locales);
  const grouped: Entry[] = codes.map(locale => {
    const show = plan(view, { ...req, locale }, 400);
    return show.found
      ? { locale, state: show.state, covered: show.coverage, missing: show.missing, view: show }
      : { locale, state: "unavailable", covered: 0, missing: [req], view: show };
  });
  const boundaries = new Set([req.from, req.until]);
  for (const item of grouped) {
    for (const notice of item.missing) {
      boundaries.add(notice.from);
      boundaries.add(notice.until);
    }
  }
  const changes = [...boundaries].sort((a, b) => a - b);
  const intervals = [];
  let together = 0;
  let total = 0;
  for (let index = 0; index + 1 < changes.length; index++) {
    const from = changes[index];
    const until = changes[index + 1];
    const empty = grouped.filter(row => row.missing.some(range => intersect(range, { from, until }))).map(row => row.locale);
    if (!empty.length) together += until - from;
    total++;
    if (intervals.length < max) intervals.push({ from, until, missing: empty, allReady: empty.length === 0 });
  }
  return {
    req,
    allReady: together,
    intervals,
    omitted: total - intervals.length,
    languages: grouped.map(row => ({ code: row.locale, state: row.state, covered: row.covered,
      absentMilliseconds: row.missing.reduce((sum, window) => sum + window.until - window.from, 0) })),
  };
}

export function venueChecklist(view: View, booth: string, venue: string, locale: string, max: number) {
  code(booth);
  code(venue);
  language(locale);
  count(max, 1, 100, "venue checklist limit");
  const result = [];
  const totals = { clips: 0, available: 0, partial: 0, held: 0, milliseconds: 0 };
  for (const { body } of view.list(booth, "clip")) {
    const report = plan(view, { booth, clip: body.id, venue, locale, from: 0, until: body.duration }, 400);
    if (!report.found) continue;
    totals.clips++;
    if (report.state === "complete") totals.available++;
    else if (report.coverage) totals.partial++;
    else totals.held++;
    totals.milliseconds += report.coverage;
    if (result.length < max) {
      result.push({ name: body.title, clip: body.id, duration: body.duration, state: report.state,
        coverage: report.coverage, missing: report.missing, withheld: report.permissionIssues,
        proof: orderProof([...report.original, ...report.showing.flatMap(row => row.proof)]) });
    }
  }
  return { venue, locale, booth, totals, result, omitted: totals.clips - result.length };
}

export function summarizeTranslator(view: View, booth: string, translator: string, max: number) {
  code(booth);
  code(translator);
  count(max, 1, 200, "translator listing limit");
  const tallies = new Map<string, { submissions: number; verified: number; duration: number; evidence: Locator[] }>();
  const rows = [];
  let countAll = 0;
  for (const { body, proof } of view.list(booth, "cue")) {
    if (body.translator !== translator) continue;
    const clip = view.find(booth, "clip", body.clip);
    const part = view.find(booth, "segment", body.segment);
    const valid = Boolean(clip && part && part.body.clip === body.clip && part.body.from <= body.from
      && part.body.until >= body.until && body.until <= clip.body.duration);
    const row = tallies.get(body.language) ?? { submissions: 0, verified: 0, duration: 0, evidence: [] };
    row.submissions++;
    row.verified += Number(valid);
    row.duration += valid ? body.until - body.from : 0;
    row.evidence.push(...proof, ...(part?.proof ?? []));
    tallies.set(body.language, row);
    if (rows.length < max) rows.push({ id: body.id, locale: body.language, clip: body.clip, segment: body.segment, valid, proof });
    countAll++;
  }
  return { booth, translator, rows, omitted: countAll - rows.length,
    languages: [...tallies.entries()].sort(([a], [b]) => a.localeCompare(b, "en")).map(([locale, row]) => ({
      locale, submissions: row.submissions, verified: row.verified, milliseconds: row.duration, proof: orderProof(row.evidence),
    })) };
}

export function compareWindows(view: View, a: Request, b: Request) {
  const one = plan(view, a, 400);
  const two = plan(view, b, 400);
  if (!one.found || !two.found) return { comparable: false as const, availability: [one.found, two.found] };
  if (one.omitted || two.omitted) throw new RangeError("window has too many cues for a complete comparison");
  const together = intersect(a, b);
  if (!together) return { comparable: false as const, availability: [true, true] };
  const shared = [];
  for (const row of one.showing) {
    for (const other of two.showing) {
      const region = intersect(row, other);
      if (region) shared.push({ ...region, first: row.caption, next: other.caption, sameWords: row.text === other.text });
    }
  }
  return { comparable: true as const, overlap: together, shared, missing: gaps(together, shared),
    bothAvailable: shared.reduce((sum, row) => sum + row.until - row.from, 0) };
}
