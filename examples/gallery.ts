import { Catalogue } from "../src/intake/catalogue.js";
import { event, type Clip, type Cue, type Heading, type Permit, type Segment } from "../src/intake/entry.js";
import { hash, LineReader, type Locator } from "../src/intake/frames.js";
import type { Request } from "../src/exhibition/playbill.js";

export function exhibition() {
  const common = { booth: "CAMPUS", edition: 1, at: 5 };
  const clip: Clip = { ...common, type: "clip", id: "FESTIVAL", title: "水灯 / Lámpara 🏮", duration: 6000, owner: "CURATOR" };
  const first: Segment = { ...common, type: "segment", id: "CULTURE", clip: clip.id, from: 0, until: 3000,
    language: "zh", token: "SOURCE-A" };
  const second: Segment = { ...first, id: "TOGETHER", from: 3000, until: 6000, token: "SOURCE-B" };
  const chapter: Heading = { ...common, type: "heading", id: "VISIT", clip: clip.id, from: 0, until: 6000, label: "交流馆" };
  const permit: Permit = { ...common, type: "permit", id: "OPEN", clip: clip.id, from: 0, until: 6000,
    venue: "AUDITORIUM", languages: ["en", "es"], authority: "CURATOR", state: "open" };
  const firstCue: Cue = { ...common, type: "cue", id: "CUE-A", clip: clip.id, segment: first.id, language: "en",
    from: 0, until: 3000, words: "Welcome <friends> & families", translator: "EDITOR" };
  const secondCue: Cue = { ...firstCue, id: "CUE-B", segment: second.id, from: 3000, until: 6000, words: "Share a story 🏮" };
  const request: Request = { booth: common.booth, clip: clip.id, venue: permit.venue, locale: "en", from: 0, until: 6000 };
  return { clip, first, second, chapter, permit, firstCue, secondCue, request };
}

export function physical(records: unknown[], ending = "\n") {
  return Buffer.from(records.map(row => JSON.stringify(row)).join(ending) + ending);
}

export function material(modifications: Partial<ReturnType<typeof exhibition>> = {}) {
  const main = { ...exhibition(), ...modifications };
  return {
    STUDIO: physical([main.clip, main.first, main.second, main.chapter]),
    ENGLISH: physical([main.firstCue, main.secondCue], "\r\n"),
    PERMS: physical([main.permit]),
  };
}

export function catalogue(inputs: Record<string, Buffer>, chunk: number) {
  const registry = new Catalogue();
  for (const [source, raw] of Object.entries(inputs)) {
    const reader = new LineReader(source, event);
    for (let position = 0; position < raw.length; position += chunk) {
      registry.add(reader.write(raw.subarray(position, position + chunk)));
    }
    registry.add(reader.end());
  }
  async function verify(pointer: Locator) {
    const raw = inputs[pointer.source];
    return Boolean(raw && raw.length >= pointer.until && pointer.from >= 0
      && hash(raw.subarray(pointer.from, pointer.until)) === pointer.sha);
  }
  return { registry, verify };
}
