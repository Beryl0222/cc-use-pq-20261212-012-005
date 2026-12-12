import assert from "node:assert/strict";
import { link, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { catalogue, exhibition, material, physical } from "../examples/gallery.js";
import { issue, checkReceipt, parseReceipt } from "../src/exhibition/receipts.js";
import { compareReceipts } from "../src/exhibition/provenance.js";
import { packageSlate, slateRequests, verifySlate } from "../src/exhibition/transfer.js";
import { calendar, planHours, scheduleRows } from "../src/exhibition/schedule.js";
import { openArchive } from "../src/intake/originals.js";
import { run } from "../src/main.js";

const { request, permit, firstCue, secondCue } = exhibition();
function ready() {
  return catalogue(material(), 2);
}

test("receipt is bound to the complete approved showing and safe subtitle text", async () => {
  const source = ready();
  const generated = issue(source.registry.view(20), request, 20);
  assert.ok(generated.issued);
  assert.deepEqual(parseReceipt(generated.receipt), generated.receipt);
  assert.equal(generated.receipt.captionCount, 2);
  assert.equal(generated.receipt.proof.length, 6);
  assert.match(generated.text, /Welcome &lt;friends&gt; &amp; families/);
  assert.match(generated.text, /00:00:03\.000 --> 00:00:06\.000/);
  const replay = await checkReceipt(generated.receipt, at => source.registry.view(at), source.verify);
  assert.deepEqual(replay, { ok: true, captionCount: 2, textSha: generated.receipt.textSha, window: request });
});

test("tampered or missing originals are rejected at physical verification", async () => {
  const raw = material();
  const initial = catalogue(raw, 11);
  const final = issue(initial.registry.view(20), request, 20);
  assert.ok(final.issued);
  const missing = catalogue({ ...raw, ENGLISH: raw.ENGLISH.subarray(0, -1) }, 6);
  const incomplete = await checkReceipt(final.receipt, at => missing.registry.view(at), missing.verify);
  assert.equal(incomplete.ok, false);
  if (incomplete.ok || !("source" in incomplete)) throw new Error("missing original should name source");
  assert.equal(incomplete.reason, "physical source no longer matches");
  assert.equal(incomplete.source.source, "ENGLISH");
  await assert.doesNotReject(async () => {
    const bad = { ...final.receipt, at: 90 };
    const check = await checkReceipt(bad, at => initial.registry.view(at), initial.verify);
    assert.deepEqual(check, { ok: false, reason: "playbill receipt contents differ" });
  });
  const list = final.receipt.proof.concat(final.receipt.proof.slice(-1));
  assert.throws(() => parseReceipt({ ...final.receipt, proof: list }), /unordered, repeated or too large/);
});

test("old receipts are recomputed at the original observation cutoff", async () => {
  const raw = material();
  const initial = catalogue(raw, 6);
  const final = issue(initial.registry.view(10), request, 10);
  assert.ok(final.issued);
  const mixed = catalogue({ ...raw,
    EDIT: physical([{ ...permit, id: "LATE-CLOSE", state: "closed", from: 3400, at: 15 }]),
  }, 77);
  const latest = issue(mixed.registry.view(100), request, 100);
  assert.equal(latest.issued, false);
  assert.equal((await checkReceipt(final.receipt, cut => mixed.registry.view(cut), mixed.verify)).ok, true);
  assert.deepEqual(await checkReceipt(final.receipt, () => mixed.registry.view(100), mixed.verify),
    { ok: false, reason: "showing decision differs at its original observation time" });
});

test("a new approved translation changes only the affected text and proof", () => {
  const both = catalogue({ ...material(), REV: physical([{ ...firstCue, edition: 2, at: 51, words: "Revised line" }]) }, 83);
  const first = issue(both.registry.view(50), request, 50);
  const next = issue(both.registry.view(51), request, 51);
  assert.ok(first.issued);
  assert.ok(next.issued);
  const changes = compareReceipts(first.receipt, next.receipt, 1);
  assert.ok(changes.comparable);
  assert.equal(changes.sameText, false);
  assert.deepEqual(changes.counts, [2, 2]);
  assert.equal(changes.totals.removed, 1);
  assert.equal(changes.totals.added, 1);
  assert.equal(changes.omitted, 1);
});

test("packet charges real references and accurately rejects a one-byte deficit", async () => {
  const raw = ready();
  const selected = packageSlate(raw.registry.view(20), 20, [request], 4096);
  assert.ok(selected.total > 0);
  assert.equal(selected.total, selected.outcomes[0].charge);
  const tight = packageSlate(raw.registry.view(20), 20, [request], selected.total);
  assert.equal(tight.outcomes[0].delivered, true);
  assert.equal(tight.unused, 0);
  const denied = packageSlate(raw.registry.view(20), 20, [request], selected.total - 1);
  assert.equal(denied.outcomes[0].delivered, false);
  assert.equal(denied.total, 0);
  assert.equal(denied.venues.length, 0);
  assert.equal((await verifySlate(tight, date => raw.registry.view(date), raw.verify)).ok, true);
  assert.equal((await verifySlate({ ...tight, unused: 1 }, date => raw.registry.view(date), raw.verify)).ok, false);
});

test("repeated source pieces count once within a venue, with distinct output subtitle charge", async () => {
  const raw = ready();
  const left = { ...request, until: 3000 };
  const right = { ...request, from: 3000 };
  const independent = packageSlate(raw.registry.view(20), 20, [right], 4096);
  const pair = packageSlate(raw.registry.view(20), 20, [left, right], 8192);
  assert.equal(pair.venues.length, 1);
  assert.equal(pair.venues[0].content.length, 2);
  assert.equal(Object.keys(pair.venues[0].subtitles).length, 2);
  assert.ok(independent.total > pair.outcomes[1].charge);
  assert.equal((await verifySlate(pair, date => raw.registry.view(date), raw.verify)).ok, true);
  assert.throws(() => packageSlate(raw.registry.view(20), 20, [left, left], 4096), /appears twice/);
  assert.throws(() => slateRequests([]), /invalid number/);
  assert.throws(() => slateRequests([{ ...left, token: "extra" }]), /fields differ/);
});

test("venue schedule defers collisions without changing a later adjacent showing", () => {
  const raw = ready();
  const rows = scheduleRows([
    { id: "OPENING", starts: 1000, slot: "SCREEN", ...request, until: 3000 },
    { id: "DUB", starts: 3999, slot: "SCREEN", ...request },
    { id: "FOLLOW", starts: 4000, slot: "SCREEN", ...request, from: 3000 },
    { id: "SUB", starts: 1100, slot: "SMALL", ...request, locale: "es" },
  ]);
  const view = raw.registry.view(20);
  const total = calendar(view, rows, 3);
  assert.deepEqual(total.counts, { approved: 2, unavailable: 0, occupied: 1, incomplete: 1 });
  assert.equal(total.omitted, 1);
  const overlap = total.coverage.find(x => x.id === "DUB");
  assert.equal(overlap?.collision, "OPENING");
  const hours = planHours(view, rows, 3500, 4500, 5);
  assert.equal(hours.rooms[0].approved, 1000);
  assert.equal(hours.rooms[0].deferred, 501);
  assert.equal(hours.rooms[1].deferred, 1000);
});

test("CLI stores and replays a program while retaining the existing receipt", async () => {
  const root = await mkdtemp(join(tmpdir(), "gallery-show-"));
  try {
    const names = Object.entries(material()).map(([name, bytes]) => ({ name, path: join(root, name), bytes }));
    await Promise.all(names.map(source => writeFile(source.path, source.bytes)));
    const manifest = join(root, "sources.json");
    await writeFile(manifest, JSON.stringify(names.map(({ name, path }) => ({ name, path }))));
    const record = join(root, "receipt.json");
    const args = ["make", manifest, "1", "20", request.booth, request.clip, request.venue, request.locale, "0", "6000", record];
    const first = await run(args);
    assert.ok(typeof first === "object" && "issued" in first && first.issued);
    const previous = await readFile(record, "utf8");
    await assert.rejects(run(args), { code: "EEXIST" });
    assert.equal(previous, await readFile(record, "utf8"));
    const read = await run(["replay", manifest, "500", "20", record]);
    assert.ok(typeof read === "object" && "ok" in read && read.ok);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("two names cannot identify the same physical original and changes invalidate physical references", async () => {
  const root = await mkdtemp(join(tmpdir(), "gallery-source-"));
  try {
    const input = join(root, "subtitle");
    const alias = join(root, "alias");
    await writeFile(input, physical([firstCue, secondCue]));
    await link(input, alias);
    await assert.rejects(openArchive([{ name: "ONE", path: input }, { name: "TWO", path: alias }], 8), /physical file is repeated/);
    const selected = await openArchive([{ name: "ONE", path: input }], 8);
    const refs = selected.archive.view(20).find("CAMPUS", "cue", firstCue.id)?.proof;
    assert.ok(refs);
    assert.equal(await selected.verify(refs[0]), true);
    await writeFile(input, physical([secondCue]));
    assert.equal(await selected.verify(refs[0]), false);
    await assert.rejects(openArchive([{ name: "DIR", path: root }], 1), /file type/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
