export type Event = Clip | Heading | Segment | Permit | Cue;
export const MAX_AT = 4_102_444_800;
export const MAX_CLIP = 3_600_000;
type RegistryFields = { id: string; edition: number; at: number; booth: string };
export type Clip = RegistryFields & { type: "clip"; title: string; duration: number; owner: string };
export type Heading = RegistryFields & { type: "heading"; clip: string; from: number; until: number; label: string };
export type Segment = RegistryFields & { type: "segment"; clip: string; from: number; until: number; language: string; token: string };
export type Permit = RegistryFields & { type: "permit"; clip: string; from: number; until: number; venue: string; languages: string[]; authority: string; state: "open" | "closed" };
export type Cue = RegistryFields & { type: "cue"; clip: string; segment: string; from: number; until: number; language: string; words: string; translator: string };

export function code(raw: unknown) {
  if (typeof raw !== "string" || !/^[A-Z][A-Z0-9-]{0,39}$/.test(raw)) throw new RangeError("invalid inventory identifier");
  return raw;
}

export function count(raw: unknown, min: number, max: number, what: string) {
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < min || raw > max) throw new RangeError("invalid " + what);
  return raw;
}

export function phrase(raw: unknown, cap: number) {
  if (typeof raw !== "string" || !raw.trim() || Buffer.byteLength(raw) > cap || /[\p{Cc}]/u.test(raw)) {
    throw new RangeError("display text is outside its bounds");
  }
  return raw;
}

export function fields(raw: unknown, exact: string[]) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new RangeError("expected an event object");
  const obj = raw as Record<string, unknown>;
  if (Object.keys(obj).length !== exact.length || !exact.every(field => Object.hasOwn(obj, field))) {
    throw new RangeError("record fields differ from the declared type");
  }
  return obj;
}

export function language(raw: unknown) {
  if (typeof raw !== "string" || !/^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(raw)) throw new RangeError("unsupported language code");
  return raw;
}

function localeGroup(raw: unknown) {
  if (!Array.isArray(raw) || !raw.length || raw.length > 20) throw new RangeError("wrong number of languages");
  const found = raw.map(language).sort();
  if (new Set(found).size !== found.length) throw new RangeError("duplicated language");
  return found;
}

function bounds(record: Record<string, unknown>) {
  const from = count(record.from, 0, MAX_CLIP - 1, "range beginning");
  return { from, until: count(record.until, from + 1, MAX_CLIP, "range end") };
}

export function event(raw: unknown): Event {
  if (!raw || typeof raw !== "object" || !("type" in raw)) throw new RangeError("record type missing");
  const common = ["type", "id", "edition", "at", "booth"];
  const base = (row: Record<string, unknown>) => ({
    id: code(row.id), booth: code(row.booth), edition: count(row.edition, 1, 10000, "edition"),
    at: count(row.at, 0, MAX_AT, "arrival time"),
  });
  switch (raw.type) {
    case "clip": {
      const row = fields(raw, [...common, "title", "duration", "owner"]);
      return { ...base(row), type: raw.type, title: phrase(row.title, 400),
        duration: count(row.duration, 1, MAX_CLIP, "clip duration"), owner: code(row.owner) };
    }
    case "heading": {
      const row = fields(raw, [...common, "clip", "from", "until", "label"]);
      return { ...base(row), type: raw.type, clip: code(row.clip), ...bounds(row), label: phrase(row.label, 400) };
    }
    case "segment": {
      const row = fields(raw, [...common, "clip", "from", "until", "language", "token"]);
      return { ...base(row), type: raw.type, clip: code(row.clip), ...bounds(row), language: language(row.language), token: code(row.token) };
    }
    case "permit": {
      const row = fields(raw, [...common, "clip", "from", "until", "venue", "languages", "authority", "state"]);
      if (row.state !== "open" && row.state !== "closed") throw new RangeError("unknown permission state");
      return { ...base(row), type: raw.type, clip: code(row.clip), ...bounds(row), languages: localeGroup(row.languages),
        venue: code(row.venue), authority: code(row.authority), state: row.state };
    }
    case "cue": {
      const row = fields(raw, [...common, "clip", "segment", "from", "until", "language", "words", "translator"]);
      return { ...base(row), type: raw.type, clip: code(row.clip), segment: code(row.segment), ...bounds(row),
        language: language(row.language), words: phrase(row.words, 4000), translator: code(row.translator) };
    }
    default: throw new RangeError("unsupported record type");
  }
}
