import { orderProof, type View, type Witness } from "../intake/catalogue.js";
import { code, language, type Clip, type Permit } from "../intake/entry.js";
import { intersect, type Range } from "./timeline.js";
import type { Locator } from "../intake/frames.js";

type Covered = Range & { state: "allowed" | "held"; reason: string | null; permits: string[]; proof: Locator[] };

export function rights(view: View, clip: Clip, venue: string, locale: string, request: Range) {
  code(venue);
  language(locale);
  const matching = view.list(clip.booth, "permit").filter(({ body }) =>
    body.clip === clip.id && body.venue === venue && body.languages.includes(locale) && body.until <= clip.duration);
  const valid = matching.filter(({ body }) => body.authority === clip.owner);
  const absent = new Set([request.from, request.until]);
  const active = new Map<string, Witness<Permit>>();
  const changes = new Map<number, { arrive: Witness<Permit>[]; depart: string[] }>();
  function at(t: number) {
    let point = changes.get(t);
    if (!point) {
      point = { arrive: [], depart: [] };
      changes.set(t, point);
    }
    return point;
  }
  for (const permit of valid) {
    const range = intersect(request, permit.body);
    if (!range) continue;
    absent.add(range.from);
    absent.add(range.until);
    at(range.from).arrive.push(permit);
    at(range.until).depart.push(permit.body.id);
  }
  const points = [...absent].sort((a, b) => a - b);
  const result: Covered[] = [];
  for (let index = 0; index + 1 < points.length; index++) {
    const from = points[index];
    const until = points[index + 1];
    const change = changes.get(from);
    if (change) {
      for (const id of change.depart) active.delete(id);
      for (const permit of change.arrive) active.set(permit.body.id, permit);
    }
    const open = [...active.values()].filter(row => row.body.state === "open");
    const closed = [...active.values()].filter(row => row.body.state === "closed");
    const accepted = open.length > 0 && closed.length === 0;
    const evidence = closed.length ? closed : open;
    const reason = accepted ? null : closed.length ? "permission is closed for this part" : "no applicable screening permission";
    const permits = evidence.map(row => row.body.id).sort();
    const proof = orderProof(evidence.flatMap(row => row.proof));
    const last = result.at(-1);
    if (last?.until === from && last.reason === reason && JSON.stringify(last.permits) === JSON.stringify(permits)) {
      last.until = until;
    } else {
      result.push({ from, until, state: accepted ? "allowed" : "held", reason, permits, proof });
    }
  }
  return {
    intervals: result,
    ignored: matching.filter(({ body }) => body.authority !== clip.owner).map(row => ({ id: row.body.id, proof: row.proof })),
  };
}
