import { orderProof, type View } from "../intake/catalogue.js";
import { language } from "../intake/entry.js";
import type { Locator } from "../intake/frames.js";
import { gaps, inside, intersect, type Finding, type Portion, type Range } from "./timeline.js";

export type TextSlice = Range & { id: string; words: string; segment: string; translator: string; proof: Locator[] };

type StartStop = { active: TextSlice[]; ended: string[] };

function intersecting(texts: TextSlice[]) {
  const boundaries = new Map<number, StartStop>();
  const update = (key: number, start: TextSlice | null, end: string | null) => {
    const current = boundaries.get(key) ?? { active: [], ended: [] };
    if (start) current.active.push(start);
    if (end) current.ended.push(end);
    boundaries.set(key, current);
  };
  for (const text of texts) {
    update(text.from, text, null);
    update(text.until, null, text.id);
  }
  const active = new Map<string, TextSlice>();
  const positions = [...boundaries.keys()].sort((a, b) => a - b);
  const readable: TextSlice[] = [];
  const issues: Finding[] = [];
  for (let i = 0; i + 1 < positions.length; i++) {
    const from = positions[i];
    const until = positions[i + 1];
    const change = boundaries.get(from)!;
    for (const id of change.ended) active.delete(id);
    for (const row of change.active) active.set(row.id, row);
    const only = active.values().next().value;
    if (only && active.size === 1) {
      const previous = readable.at(-1);
      if (previous?.until === from && previous.id === only.id) previous.until = until;
      else readable.push({ ...only, from, until });
    } else if (active.size > 1) {
      const rows = [...active.values()];
      issues.push({ from, until, reason: "overlapping subtitle records", objects: rows.map(row => row.id).sort(),
        proof: orderProof(rows.flatMap(row => row.proof)) });
    }
  }
  return { readable, issues };
}

export function captions(view: View, booth: string, clip: string, locale: string, request: Range, portions: Portion[]) {
  language(locale);
  const originals = new Map<string, Portion[]>();
  for (const part of portions) {
    const arranged = originals.get(part.segment) ?? [];
    arranged.push(part);
    originals.set(part.segment, arranged);
  }
  const violation: Finding[] = [];
  const accepted: TextSlice[] = [];
  for (const { body, proof } of view.list(booth, "cue")) {
    if (body.clip !== clip || body.language !== locale) continue;
    const scope = intersect(body, request);
    if (!scope) continue;
    const declared = view.find(booth, "segment", body.segment);
    if (!declared || declared.body.clip !== clip || !inside(body, declared.body)) {
      violation.push({ ...scope, reason: "caption does not match a single verified source segment", objects: [body.id, body.segment],
        proof: orderProof([...proof, ...(declared?.proof ?? [])]) });
      continue;
    }
    const coverage = [];
    for (const original of originals.get(body.segment) ?? []) {
      const part = intersect(scope, original);
      if (!part) continue;
      coverage.push(part);
      accepted.push({ ...part, id: body.id, words: body.words, segment: body.segment, translator: body.translator,
        proof: orderProof([...proof, ...original.proof]) });
    }
    for (const part of gaps(scope, coverage)) {
      violation.push({ ...part, reason: "caption source is unresolved within the requested window",
        objects: [body.id, body.segment], proof: orderProof([...proof, ...declared.proof]) });
    }
  }
  const checked = intersecting(accepted);
  return { text: checked.readable, findings: [...violation, ...checked.issues] };
}
