import assert from "node:assert/strict";
import { test } from "node:test";
import { catalogue, exhibition, material, physical } from "../examples/gallery.js";
import { captions } from "../src/screening/captions.js";
import { rights } from "../src/screening/rights.js";
import { chapters, venueConflicts } from "../src/screening/chapters.js";
import { gaps, intersect, requested, timeline } from "../src/screening/timeline.js";
import { difference, plan, subtitles } from "../src/exhibition/playbill.js";
import { compareWindows, summarizeTranslator, translatedCoverage, venueChecklist } from "../src/exhibition/coverage.js";
import { byBooth, localeProof, venueSources } from "../src/exhibition/program-audit.js";
import { captionRegister, permissionsByVenue, traceShowing } from "../src/exhibition/provenance.js";

const data = exhibition();
const base = material();
function inspect(extra: unknown[] = [], when = 300) {
  return catalogue({ ...base, MORE: physical(extra) }, 7).registry.view(when);
}
function report(view = inspect()) {
  const found = plan(view, data.request, 100);
  assert.ok(found.found);
  return found;
}

test("a regular program contains disjoint captions with complete original and permit references", () => {
  const output = report();
  assert.equal(output.state, "complete");
  assert.equal(output.coverage, 6000);
  assert.deepEqual(output.showing.map(x => [x.caption, x.segment, x.from, x.until]), [
    ["CUE-A", "CULTURE", 0, 3000], ["CUE-B", "TOGETHER", 3000, 6000],
  ]);
  assert.deepEqual(output.showing[1].proof.map(x => x.source), ["ENGLISH", "PERMS", "STUDIO"]);
  assert.deepEqual(output.missing, []);
  assert.equal(output.chapters.visible[0].id, "VISIT");
});

test("different clips and booths cannot contribute to overlapping original spans", () => {
  const rival = { ...data.first, id: "OVERLAY", from: 1200, until: 1800 };
  const separate = report(inspect([{ ...rival, booth: "OTHER" }, { ...rival, clip: "DIFFERENT" }]));
  const overlapping = report(inspect([rival]));
  assert.equal(separate.coverage, 6000);
  assert.equal(overlapping.coverage, 5400);
  assert.deepEqual(overlapping.missing, [{ from: 1200, until: 1800 }]);
  assert.equal(overlapping.showing.filter(row => row.caption === "CUE-A").length, 2);
  assert.equal(overlapping.sourceIssues[0].reason, "multiple original segments claim this time");
});

test("overlap in one section cannot hide an unrelated later translation", () => {
  const added = { ...data.firstCue, id: "EXTRA", from: 2500, until: 3000 };
  const view = inspect([added]);
  const selected = timeline(view, "CAMPUS", "FESTIVAL", data.request);
  assert.ok(selected.found);
  const subtitles = captions(view, "CAMPUS", "FESTIVAL", "en", data.request, selected.verified);
  assert.deepEqual(subtitles.text.map(row => [row.from, row.until]), [[0, 2500], [3000, 6000]]);
  assert.equal(subtitles.findings[0].reason, "overlapping subtitle records");
  assert.deepEqual(subtitles.findings[0].objects, ["CUE-A", "EXTRA"]);
  assert.equal(report(view).coverage, 5500);
});

test("correct authority and venue determine the affected interval", () => {
  const closure = { ...data.permit, id: "CLOSE", from: 900, until: 1200, state: "closed" };
  const wrong = { ...closure, id: "WRONG", from: 1800, until: 2200, authority: "VISITOR" };
  const another = { ...closure, id: "OTHER", from: 4500, until: 5000, venue: "OTHER" };
  const view = inspect([closure, wrong, another]);
  const grants = rights(view, data.clip, "AUDITORIUM", "en", data.request);
  assert.deepEqual(grants.intervals.map(x => [x.from, x.until, x.state]), [
    [0, 900, "allowed"], [900, 1200, "held"], [1200, 6000, "allowed"],
  ]);
  assert.deepEqual(grants.ignored.map(row => row.id), ["WRONG"]);
  const authorized = permissionsByVenue(view, "CAMPUS", "en", 10);
  assert.deepEqual(authorized.venues.map(x => [x.id, x.open, x.closed, x.ignored]), [
    ["AUDITORIUM", 1, 1, 1], ["OTHER", 0, 1, 0],
  ]);
  assert.deepEqual(report(view).missing, [{ from: 900, until: 1200 }]);
});

test("a translation outside its referenced source range is diagnosed instead of clipped silently", () => {
  const changed = { ...data.firstCue, edition: 2, until: 3100 };
  const view = inspect([changed]);
  const checked = captionRegister(view, "CAMPUS", "FESTIVAL", "en", 10);
  assert.ok(checked.known);
  assert.deepEqual(checked.outcomes, { eligible: 1, unlinked: 0, outOfBounds: 1 });
  const trace = traceShowing(view, data.request, 300);
  assert.ok(trace.found);
  assert.equal(trace.state, "held");
  if (trace.state !== "held") throw new Error("wrong showing status");
  assert.equal(trace.captions[0].reason, "caption does not match a single verified source segment");
  assert.equal(trace.timelines.length, 0);
  assert.equal(trace.approvals.length, 0);
  assert.equal(report(view).coverage, 3000);
});

test("report limits disclose omissions and do not change coverage", () => {
  const baseline = inspect();
  const cut = plan(baseline, data.request, 1);
  assert.ok(cut.found);
  assert.equal(cut.count, 2);
  assert.equal(cut.showing.length, 1);
  assert.equal(cut.coverage, 6000);
  assert.equal(cut.omitted, 1);
  assert.equal(cut.state, "partial");
  assert.deepEqual(cut.missing, []);
  assert.equal(plan(baseline, { ...data.request, until: 6500 }, 5).found, false);
  assert.throws(() => plan(baseline, data.request, 0), /program entry limit/);
});

test("adjacent approved windows are gap-free and bounded separately", () => {
  const first = requested(0, 3000);
  const second = requested(3000, 6000);
  assert.equal(intersect(first, second), null);
  assert.deepEqual(gaps(data.request, [second, first]), []);
  assert.deepEqual(gaps(data.request, [{ from: 0, until: 1000 }, { from: 4000, until: 6000 }]), [{ from: 1000, until: 4000 }]);
  assert.throws(() => requested(3000, 3000), /window end/);
  const a = { ...data.request, ...first };
  const b = { ...data.request, ...second };
  const disjoint = compareWindows(inspect(), a, b);
  assert.equal(disjoint.comparable, false);
  const full = compareWindows(inspect(), a, data.request);
  assert.ok(full.comparable);
  assert.equal(full.bothAvailable, 3000);
  assert.equal(full.shared[0].sameWords, true);
});

test("late closure changes the correct showing window and report totals", () => {
  const correction = { ...data.permit, id: "CHANGE", from: 1500, until: 3000, state: "closed", at: 500 };
  const earlier = inspect([correction], 100);
  const later = inspect([correction], 510);
  const changed = difference(earlier, later, data.request, 1);
  assert.ok(changed.comparable);
  assert.deepEqual(changed.coverage, [6000, 4500]);
  assert.deepEqual(changed.counts, { added: 1, missing: 1, amended: 0, same: 1 });
  assert.equal(changed.omitted, 1);
  assert.equal(venueChecklist(later, "CAMPUS", "AUDITORIUM", "en", 10).totals.partial, 1);
  const conflicts = venueConflicts(later, "CAMPUS", "AUDITORIUM", "en", 10);
  assert.equal(conflicts.counts.permissions, 1);
  assert.deepEqual(conflicts.evidence[0].range, { from: 1500, until: 3000 });
});

test("multilingual staging counts genuinely covered time across scopes", () => {
  const es = { ...data.firstCue, id: "SPANISH", language: "es", words: "Bienvenidos" };
  const view = inspect([es]);
  const { locale: _, ...req } = data.request;
  const compared = translatedCoverage(view, req, ["en", "es"], 10);
  assert.equal(compared.allReady, 3000);
  assert.deepEqual(compared.languages.map(row => [row.code, row.covered]), [["en", 6000], ["es", 3000]]);
  assert.deepEqual(compared.intervals[1].missing, ["es"]);
  assert.throws(() => translatedCoverage(view, req, ["en", "en"], 4), /must be distinct/);
  const translator = summarizeTranslator(view, "CAMPUS", "EDITOR", 1);
  assert.equal(translator.omitted, 2);
  assert.deepEqual(translator.languages.map(row => row.milliseconds), [6000, 3000]);
});

test("chapter coverage detects real repeated headings while preserving the approved time", () => {
  const another = { ...data.chapter, id: "EXTRA-CHAPTER", from: 1400, until: 1700 };
  const ignored = { ...another, id: "OVERRUN", from: 6000, until: 7000 };
  const view = inspect([another, ignored]);
  const result = chapters(view, "CAMPUS", "FESTIVAL", "AUDITORIUM", "en", 1);
  assert.ok(result.available);
  assert.equal(result.number, 2);
  assert.equal(result.omitted, 1);
  assert.equal(result.duplicateHeadingMilliseconds, 300);
  assert.equal(result.chapters[0].approved, true);
});

test("venue bytes measure physical material shared among clips or languages once", () => {
  const es = { ...data.firstCue, id: "SPANISH", language: "es", words: "Bienvenidos" };
  const view = inspect([es]);
  const overview = byBooth(view, "AUDITORIUM", "en", 10);
  assert.deepEqual(overview.total, { ready: 1, partial: 0, pending: 0, duration: 6000, approved: 6000 });
  const selected = localeProof(view, "CAMPUS", "FESTIVAL", "AUDITORIUM", ["en", "es"]);
  assert.ok(selected.exists);
  assert.ok(selected.sourceBytes < selected.groups.reduce((n, row) => n + row.bytes, 0));
  const allowed = venueSources(view, "CAMPUS", "AUDITORIUM", "en", 10, selected.sourceBytes);
  assert.equal(allowed.canStage, true);
  assert.equal(allowed.complete, 1);
  assert.equal(venueSources(view, "CAMPUS", "AUDITORIUM", "en", 10, allowed.bytes - 1).canStage, false);
});

test("subtitle export rejects overlaps and encodes edge times and punctuation", () => {
  assert.throws(() => subtitles([{ from: 100, until: 200 }, { from: 190, until: 250 }], () => "word"), /timestamps overlap/);
  assert.throws(() => subtitles([{ from: 1, until: 1 }], () => "word"), /window end/);
  const result = subtitles([{ from: 0, until: 1002 }, { from: 3_599_999, until: 3_600_000 }], i => i ? "end" : "<sample>");
  const instructions = result.split("\n").filter(line => line.includes("-->"));
  assert.deepEqual(instructions, [
    "00:00:00.000 --> 00:00:01.002",
    "00:59:59.999 --> 01:00:00.000",
  ]);
  assert.ok(result.includes("&lt;sample&gt;"));
});

test("a higher edition repairs a quarantined caption without covering an unrelated booth", () => {
  const updates = [
    { ...data.firstCue, edition: 2, at: 21, words: "Candidate A" },
    { ...data.firstCue, edition: 2, at: 21, words: "Candidate B" },
    { ...data.firstCue, edition: 3, at: 44, words: "Settled" },
    { ...data.firstCue, booth: "ALTERNATE", edition: 20, at: 15, words: "Out of scope" },
  ];
  assert.equal(report(inspect(updates, 20)).coverage, 6000);
  assert.equal(report(inspect(updates, 21)).coverage, 3000);
  const again = report(inspect(updates, 44));
  assert.equal(again.coverage, 6000);
  assert.equal(again.showing[0].text, "Settled");
  assert.equal(again.showing[1].text, data.secondCue.words);
});
