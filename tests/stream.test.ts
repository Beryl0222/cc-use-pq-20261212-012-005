import assert from "node:assert/strict";
import { test } from "node:test";
import { catalogue, exhibition, material, physical } from "../examples/gallery.js";
import { event, language, phrase } from "../src/intake/entry.js";
import { hash, LineReader, MAX_LINE, MAX_SOURCE } from "../src/intake/frames.js";
import { competingEditions, inspectByte, inventory, sourceRanges } from "../src/intake/inspection.js";
import { sourceTypes, viewChanges } from "../src/intake/divergence.js";

function read(raw: Buffer, indices: number[]) {
  const reader = new LineReader("EXAMPLE", event);
  let previous = 0;
  const output = [];
  for (const cut of indices) {
    output.push(...reader.write(raw.subarray(previous, cut)));
    previous = cut;
  }
  output.push(...reader.write(raw.subarray(previous)), ...reader.end());
  return output;
}

test("every possible split preserves visible UTF-8 and source span", () => {
  const { clip, firstCue, secondCue } = exhibition();
  const raw = physical([clip, firstCue, secondCue], "\r\n");
  const stable = read(raw, []);
  for (let i = 0; i < raw.length; i++) {
    const segmented = read(raw, [i]);
    assert.deepEqual(segmented, stable);
  }
  assert.equal(stable.length, 3);
  assert.equal(stable[2].at.until, raw.length);
  assert.ok(stable.every(row => row.kind === "record"));
  for (const row of stable) {
    assert.equal(row.at.sha, hash(raw.subarray(row.at.from, row.at.until)));
  }
});

test("empty lines preserve physical offsets across separate write calls", () => {
  const { permit } = exhibition();
  const one = physical([permit]);
  const blank = Buffer.from("\r\n\n");
  const source = Buffer.concat([blank, one, blank]);
  const result = read(source, [1, 3, 68, source.length - 2]);
  assert.equal(result.length, 1);
  assert.equal(result[0].at.from, blank.length);
  assert.equal(result[0].at.until, blank.length + one.length);
});

test("an unclosed physical line does not silently become a valid event", () => {
  const { permit } = exhibition();
  const raw = physical([permit]).subarray(0, -1);
  const report = read(raw, [2, 19]);
  assert.equal(report.length, 1);
  assert.equal(report[0].kind, "diagnostic");
  if (report[0].kind !== "diagnostic") throw new Error("unclosed row accepted");
  assert.equal(report[0].reason, "source ended before the record was closed");
  assert.equal(report[0].at.until, raw.length);
});

test("invalid UTF-8 does not consume the following valid record", () => {
  const { clip, first } = exhibition();
  const start = physical([clip]);
  const broken = Buffer.from([0xe8, 0x9a, 0x0a]);
  const end = physical([first]);
  const combined = Buffer.concat([start, broken, end]);
  const stable = read(combined, []);
  const result = read(combined, [1, start.length, start.length + 1, start.length + 2, start.length + 3]);
  assert.deepEqual(result, stable);
  assert.deepEqual(result.map(item => item.kind), ["record", "diagnostic", "record"]);
  assert.equal(result[1].at.from, start.length);
  assert.equal(result[2].at.from, start.length + broken.length);
});

test("line limit rejects only the oversized region and preserves its physical digest", () => {
  const { second } = exhibition();
  const long = Buffer.alloc(MAX_LINE + 22, 120);
  long[long.length - 1] = 10;
  const valid = physical([second]);
  const result = read(Buffer.concat([long, valid]), [1, MAX_LINE - 1, MAX_LINE, MAX_LINE + 1, long.length + 2]);
  assert.equal(result.length, 2);
  assert.equal(result[0].kind, "diagnostic");
  assert.equal(result[0].at.sha, hash(long));
  assert.equal(result[0].at.until, long.length);
  assert.equal(result[1].kind, "record");
  assert.equal(result[1].at.from, long.length);
});

test("attempting to exceed source size leaves reader state usable", () => {
  const { chapter } = exhibition();
  const reader = new LineReader("EXAMPLE", event);
  const actual = physical([chapter]);
  reader.write(actual.subarray(0, 11));
  assert.throws(() => reader.write(Buffer.alloc(MAX_SOURCE)), /source exceeds/);
  const result = reader.write(actual.subarray(11));
  assert.equal(result.length, 1);
  assert.equal(result[0].at.from, 0);
  assert.equal(result[0].at.until, actual.length);
  assert.deepEqual(reader.end(), []);
  assert.deepEqual(reader.end(), []);
  assert.throws(() => reader.write(actual), /already closed/);
});

test("every registered record is round-trippable and validates its specific business fields", () => {
  const { clip, first, chapter, permit, firstCue } = exhibition();
  for (const item of [clip, first, chapter, permit, firstCue]) {
    assert.deepEqual(event(JSON.parse(JSON.stringify(item))), item);
  }
  assert.throws(() => event({ ...clip, duration: 0 }), /clip duration/);
  assert.throws(() => event({ ...first, until: first.from }), /range end/);
  assert.throws(() => event({ ...chapter, unrecognized: true }), /fields differ/);
  assert.throws(() => event({ ...permit, languages: ["en", "en"] }), /duplicated language/);
  assert.throws(() => event({ ...firstCue, translator: "lowercase" }), /inventory identifier/);
  assert.equal(language("es-MX"), "es-MX");
  assert.throws(() => language("es-mx"), /language code/);
  assert.throws(() => phrase("a\nb", 10), /outside its bounds/);
});

test("same-edition competing values remain visible regardless of physical insertion order", () => {
  const { firstCue } = exhibition();
  const raw = material();
  const a = physical([{ ...firstCue, edition: 2, words: "One version", at: 30 }]);
  const b = physical([{ ...firstCue, edition: 2, words: "Another edition", at: 30 }]);
  const one = catalogue({ ...raw, DUB: a, LATER: b }, 1).registry;
  const two = catalogue({ LATER: b, DUB: a, ...raw }, 32768).registry;
  const initial = one.view(20);
  const later = one.view(35);
  assert.deepEqual(later.disputed, two.view(35).disputed);
  assert.equal(initial.find("CAMPUS", "cue", firstCue.id)?.body.words, firstCue.words);
  assert.equal(later.find("CAMPUS", "cue", firstCue.id), undefined);
  const contested = competingEditions(later, "CAMPUS", "cue", 1);
  assert.equal(contested.total, 1);
  assert.equal(contested.choices[0].edition, 2);
  assert.equal(contested.choices[0].evidence.length, 2);
  assert.deepEqual(viewChanges(initial, later, "CAMPUS", 10).newConflicts, ["CAMPUS/cue/CUE-A"]);
});

test("archive footprint and byte inspection distinguish two sources from exact repeated observations", () => {
  const { clip, permit } = exhibition();
  const raw = material();
  const primary = physical([clip, permit]);
  const source = catalogue({ ...raw, MIXED: primary, AGAIN: primary }, 31).registry.view(20);
  const summary = inventory(source, "CAMPUS", 2);
  assert.equal(summary.total, 7);
  assert.equal(summary.omitted, 5);
  assert.deepEqual(summary.types, { clip: 1, segment: 2, permit: 1, cue: 2, heading: 1 });
  const data = sourceTypes(source, "MIXED", 1);
  assert.deepEqual(data.types.map(row => row.type), ["clip", "permit"]);
  assert.equal(data.total, 2);
  assert.equal(data.omitted, 1);
  const offset = primary.indexOf(Buffer.from("AUDITORIUM"));
  assert.ok(offset > 0);
  const found = inspectByte(source, "MIXED", offset);
  assert.ok(found.found);
  assert.equal(found.evidence[0].id, permit.id);
  const range = sourceRanges(source, "MIXED", 0, primary.length, 1);
  assert.deepEqual(range.stats, { found: 2, disputed: 0, rejected: 0 });
  assert.equal(range.omitted, 1);
});

test("a CR at the end of an unclosed line does not finish a physically truncated record", () => {
  const raw = physical([exhibition().first], "\r\n");
  const noBreak = raw.subarray(0, -1);
  const result = read(noBreak, [noBreak.length - 2]);
  assert.equal(result[0].kind, "diagnostic");
  assert.equal(result[0].at.sha, hash(noBreak));
  const complete = read(raw, [raw.length - 1]);
  assert.equal(complete[0].kind, "record");
  assert.equal(complete[0].at.until, raw.length);
});
