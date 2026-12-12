import { type View, orderProof } from "../intake/catalogue.js";
import { code, count, fields, language, MAX_AT, MAX_CLIP } from "../intake/entry.js";
import { plan, type Request } from "./playbill.js";
import type { Locator } from "../intake/frames.js";

type Program = {
  id: string;
  starts: number;
  slot: string;
  request: Request;
};

export function scheduleRows(raw: unknown): Program[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > 200) throw new RangeError("invalid program count");
  const ids = new Set<string>();
  return raw.map(item => {
    const row = fields(item, ["id", "starts", "slot", "booth", "clip", "venue", "locale", "from", "until"]);
    const id = code(row.id);
    if (ids.has(id)) throw new RangeError("program appears twice");
    ids.add(id);
    const from = count(row.from, 0, MAX_CLIP - 1, "window start");
    return { id, starts: count(row.starts, 0, MAX_AT, "program start"), slot: code(row.slot),
      request: { booth: code(row.booth), clip: code(row.clip), venue: code(row.venue), locale: language(row.locale),
        from, until: count(row.until, from + 1, MAX_CLIP, "window end") } };
  });
}

export function calendar(view: View, programs: Program[], max: number) {
  count(max, 1, 200, "calendar row limit");
  const ordered = programs.toSorted((a, b) => a.starts - b.starts || a.id.localeCompare(b.id, "en"));
  const rooms = new Map<string, { to: number; chosen: string }>();
  const coverage = [];
  const counts = { approved: 0, unavailable: 0, occupied: 0, incomplete: 0 };
  const combined: Locator[] = [];
  for (const item of ordered) {
    const place = `${item.request.venue}/${item.slot}`;
    const report = plan(view, item.request, 400);
    const ends = item.starts + item.request.until - item.request.from;
    const current = rooms.get(place);
    const evidence = report.found ? orderProof([...report.original, ...report.showing.flatMap(row => row.proof)]) : [];
    const collision = current && current.to > item.starts ? current.chosen : null;
    let state: keyof typeof counts;
    if (!report.found) state = "unavailable";
    else if (report.state !== "complete") state = "incomplete";
    else if (collision) state = "occupied";
    else {
      state = "approved";
      rooms.set(place, { to: ends, chosen: item.id });
      combined.push(...evidence);
    }
    counts[state]++;
    if (coverage.length < max) {
      coverage.push({ id: item.id, place, starts: item.starts, ends, state, collision,
        supported: report.found ? report.coverage : 0, missing: report.found ? report.missing : [], references: evidence });
    }
  }
  return { counts, coverage, omitted: ordered.length - coverage.length, approvedProof: orderProof(combined) };
}

export function planHours(view: View, programs: Program[], from: number, until: number, cap: number) {
  count(from, 0, MAX_AT - 1, "first calendar moment");
  count(until, from + 1, MAX_AT, "last calendar moment");
  count(cap, 1, 100, "hour result cap");
  const agenda = calendar(view, programs, 200);
  type Row = typeof agenda.coverage[number];
  const duration = (row: Row) => Math.max(0, Math.min(row.ends, until) - Math.max(row.starts, from));
  const totals = new Map<string, { approved: number; deferred: number; entries: number; references: Locator[] }>();
  for (const row of agenda.coverage) {
    const span = duration(row);
    if (!span) continue;
    const room = totals.get(row.place) ?? { approved: 0, deferred: 0, entries: 0, references: [] };
    if (row.state === "approved") room.approved += span;
    else room.deferred += span;
    room.entries++;
    room.references.push(...row.references);
    totals.set(row.place, room);
  }
  const ordered = Array.from(totals).sort(([a], [b]) => a.localeCompare(b, "en"));
  return { from, until, rooms: ordered.slice(0, cap).map(([place, row]) => ({
    place, approved: row.approved, deferred: row.deferred, entries: row.entries, proof: orderProof(row.references),
  })), omitted: Math.max(0, ordered.length - cap) };
}
