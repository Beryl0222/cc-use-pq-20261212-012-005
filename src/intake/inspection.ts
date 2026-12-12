import type { View } from "./catalogue.js";
import { code, count, type Event } from "./entry.js";
import { MAX_SOURCE, type Locator } from "./frames.js";

type EntryNotice = { locator: Locator; case: "found" | "disputed" | "rejected"; id: string | null; type: Event["type"] | null; detail: string | null };

function index(view: View, source: string) {
  const items: EntryNotice[] = [];
  for (const row of view.accepted) {
    for (const at of row.proof) {
      if (at.source !== source) continue;
      items.push({ locator: at, case: "found", id: row.body.id, type: row.body.type, detail: null });
    }
  }
  for (const row of view.disputed) {
    for (const alternative of row.alternatives) {
      for (const at of alternative.proof) {
        if (at.source !== source) continue;
        items.push({ locator: at, case: "disputed", id: alternative.body.id, type: alternative.body.type, detail: row.identity });
      }
    }
  }
  for (const row of view.rejected) {
    if (row.at.source !== source) continue;
    items.push({ locator: row.at, case: "rejected", id: null, type: null, detail: row.reason });
  }
  return items.sort((a, b) => a.locator.from - b.locator.from || a.locator.until - b.locator.until);
}

export function sourceRanges(view: View, source: string, from: number, until: number, maximum: number) {
  code(source);
  count(from, 0, MAX_SOURCE - 1, "source beginning");
  count(until, from + 1, MAX_SOURCE, "source end");
  count(maximum, 1, 250, "source result count");
  const covered = index(view, source).filter(row => row.locator.from < until && row.locator.until > from);
  const stats = { found: 0, disputed: 0, rejected: 0 };
  for (const item of covered) stats[item.case]++;
  return { source, from, until, stats, findings: covered.slice(0, maximum), omitted: Math.max(0, covered.length - maximum) };
}

export function inspectByte(view: View, source: string, offset: number) {
  code(source);
  count(offset, 0, MAX_SOURCE - 1, "source offset");
  const evidence = index(view, source).filter(row => row.locator.from <= offset && offset < row.locator.until);
  const first = evidence[0];
  if (!first) return { found: false as const, source, offset, why: "no visible record covers the byte" };
  return { found: true as const, source, offset, relative: offset - first.locator.from, evidence };
}

export function inventory(view: View, booth: string, limit: number) {
  code(booth);
  count(limit, 1, 200, "inventory result limit");
  const types = { clip: 0, segment: 0, permit: 0, cue: 0, heading: 0 };
  const sources = new Map<string, Set<string>>();
  const rows = [];
  for (const row of view.accepted) {
    if (row.body.booth !== booth) continue;
    types[row.body.type]++;
    for (const { source } of row.proof) {
      const items = sources.get(source) ?? new Set<string>();
      items.add(row.body.type + "/" + row.body.id);
      sources.set(source, items);
    }
    if (rows.length < limit) rows.push({ id: row.body.id, type: row.body.type, edition: row.body.edition, proof: row.proof });
  }
  const candidates = view.disputed.filter(row => row.station === booth);
  const total = Object.values(types).reduce((n, x) => n + x, 0);
  return { booth, types, total, rows, omitted: total - rows.length, disputed: candidates.length,
    sources: [...sources.entries()].sort(([a], [b]) => a.localeCompare(b, "en")).map(([source, items]) => ({ source, count: items.size })) };
}

export function competingEditions(view: View, booth: string, kind: Event["type"], maximum: number) {
  code(booth);
  count(maximum, 1, 200, "disputed edition limit");
  const selected = view.disputed.filter(row => row.station === booth && row.alternatives.some(x => x.body.type === kind));
  const limited = selected.slice(0, maximum);
  return { booth, kind, total: selected.length, omitted: selected.length - limited.length,
    choices: limited.map(row => ({ id: row.identity, edition: row.revision,
      evidence: row.alternatives.map(x => ({ event: x.body, sources: x.proof })) })) };
}
