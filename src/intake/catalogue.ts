import { type Frame, type Locator } from "./frames.js";
import { code, count, MAX_AT, type Event } from "./entry.js";

export type Witness<T extends Event = Event> = { body: T; proof: Locator[] };
type Dispute = { station: string; identity: string; revision: number; alternatives: Witness[] };

export function orderProof(refs: Locator[]) {
  const unique = new Map<string, Locator>();
  for (const ref of refs) unique.set(`${ref.source}/${ref.from}/${ref.until}/${ref.sha}`, ref);
  return Array.from(unique.values()).sort((a, b) => a.source.localeCompare(b.source, "en") || a.from - b.from || a.until - b.until);
}

function identity(event: Event) {
  return [event.booth, event.type, event.id].join("/");
}

export class Catalogue {
  private readonly table = new Map<string, Witness[]>();
  private readonly rejected: Extract<Frame<Event>, { kind: "diagnostic" }>[] = [];
  private size = 0;
  add(records: readonly Frame<Event>[]) {
    if (this.size + records.length > 65_000) throw new RangeError("archive frame budget exhausted");
    this.size += records.length;
    for (const item of records) {
      if (item.kind === "diagnostic") {
        this.rejected.push(item);
        continue;
      }
      const key = identity(item.body);
      const group = this.table.get(key) ?? [];
      const content = JSON.stringify(item.body);
      const known = group.find(row => JSON.stringify(row.body) === content);
      if (known) known.proof.push(item.at);
      else group.push({ body: item.body, proof: [item.at] });
      this.table.set(key, group);
    }
  }

  view(cutoff: number) {
    count(cutoff, 0, MAX_AT, "archive observation time");
    const accepted: Witness[] = [];
    const conflicts: Dispute[] = [];
    for (const [key, group] of this.table) {
      const candidates = group.filter(row => row.body.at <= cutoff);
      if (!candidates.length) continue;
      const revision = candidates.reduce((n, row) => Math.max(n, row.body.edition), 0);
      const current = candidates.filter(row => row.body.edition === revision)
        .map(row => ({ body: row.body, proof: orderProof(row.proof) }))
        .sort((a, b) => JSON.stringify(a.body).localeCompare(JSON.stringify(b.body), "en"));
      if (current.length === 1) accepted.push(current[0]);
      else conflicts.push({ station: current[0].body.booth, identity: key, revision, alternatives: current });
    }
    accepted.sort((a, b) => identity(a.body).localeCompare(identity(b.body), "en"));
    conflicts.sort((a, b) => a.identity.localeCompare(b.identity, "en"));
    return new View(accepted, conflicts, this.rejected.toSorted((a, b) =>
      a.at.source.localeCompare(b.at.source, "en") || a.at.from - b.at.from));
  }
}

export class View {
  private readonly index: Map<string, Witness>;
  constructor(readonly accepted: Witness[], readonly disputed: Dispute[], readonly rejected: Extract<Frame<Event>, { kind: "diagnostic" }>[]) {
    this.index = new Map(accepted.map(row => [identity(row.body), row]));
  }

  find<K extends Event["type"]>(booth: string, type: K, id: string) {
    return this.index.get([code(booth), type, code(id)].join("/")) as Witness<Extract<Event, { type: K }>> | undefined;
  }

  list<K extends Event["type"]>(booth: string, type: K) {
    code(booth);
    return this.accepted.filter((p): p is Witness<Extract<Event, { type: K }>> => p.body.booth === booth && p.body.type === type);
  }
}
