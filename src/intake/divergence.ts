import type { View, Witness } from "./catalogue.js";
import { code, count, type Event } from "./entry.js";
import type { Locator } from "./frames.js";

export function viewChanges(before: View, after: View, booth: string, limit: number) {
  code(booth);
  count(limit, 1, 200, "view change limit");
  const index = (read: View) => new Map(read.accepted.filter(row => row.body.booth === booth)
    .map(row => [`${row.body.type}/${row.body.id}`, row]));
  const originals = index(before);
  const latest = index(after);
  const formerProof = new Set(before.disputed.filter(x => x.station === booth).map(x => x.identity));
  const newProof = new Set(after.disputed.filter(x => x.station === booth).map(x => x.identity));
  const records = [];
  const totals = { added: 0, retired: 0, amended: 0, equal: 0 };
  function show(value: Witness | undefined) {
    if (!value) return null;
    return { at: value.body.at, edition: value.body.edition, proof: value.proof };
  }
  for (const id of [...new Set([...originals.keys(), ...latest.keys()])].sort()) {
    const a = originals.get(id);
    const b = latest.get(id);
    const difference = !a ? "added" : !b ? "retired" : JSON.stringify(a.body) === JSON.stringify(b.body) ? "equal" : "amended";
    totals[difference]++;
    if (difference !== "equal" && records.length < limit) records.push({ id, difference, earlier: show(a), current: show(b) });
  }
  return { booth, totals, records, omitted: totals.added + totals.retired + totals.amended - records.length,
    newConflicts: [...newProof].filter(id => !formerProof.has(id)),
    clearedConflicts: [...formerProof].filter(id => !newProof.has(id)) };
}

export function sourceTypes(view: View, source: string, maximum: number) {
  code(source);
  count(maximum, 1, 200, "source type detail limit");
  const types = new Map<Event["type"], { records: number; from: number; end: number; bytes: number }>();
  const spots: { id: string; type: Event["type"]; pointers: Locator[] }[] = [];
  let total = 0;
  for (const row of view.accepted) {
    const references = row.proof.filter(ref => ref.source === source);
    if (!references.length) continue;
    const entry = types.get(row.body.type) ?? { records: 0, from: Number.MAX_SAFE_INTEGER, end: 0, bytes: 0 };
    entry.records++;
    for (const at of references) {
      entry.from = Math.min(entry.from, at.from);
      entry.end = Math.max(entry.end, at.until);
      entry.bytes += at.until - at.from;
    }
    types.set(row.body.type, entry);
    if (spots.length < maximum) spots.push({ id: row.body.id, type: row.body.type, pointers: references });
    total++;
  }
  return { source, total, spots, omitted: total - spots.length,
    types: [...types].sort(([a], [b]) => a.localeCompare(b, "en")).map(([type, data]) => ({ type, ...data })) };
}
