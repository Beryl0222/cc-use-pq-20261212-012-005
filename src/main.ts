import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { code, count, language, MAX_AT, MAX_CLIP, type Event } from "./intake/entry.js";
import { openArchive, readJson } from "./intake/originals.js";
import { competingEditions, inspectByte, inventory, sourceRanges } from "./intake/inspection.js";
import { MAX_SOURCE } from "./intake/frames.js";
import { plan, difference, type Request } from "./exhibition/playbill.js";
import { translatedCoverage, summarizeTranslator, venueChecklist, compareWindows } from "./exhibition/coverage.js";
import { issue, checkReceipt } from "./exhibition/receipts.js";
import { packageSlate, slateRequests, verifySlate } from "./exhibition/transfer.js";
import { calendar, planHours, scheduleRows } from "./exhibition/schedule.js";
import { chapters, venueConflicts } from "./screening/chapters.js";
import { captionRegister, compareReceipts, permissionsByVenue, traceShowing } from "./exhibition/provenance.js";
import { sourceTypes, viewChanges } from "./intake/divergence.js";
import { byBooth, localeProof, venueSources } from "./exhibition/program-audit.js";

const help = [
  "screen INPUT BLOCK AT BOOTH CLIP VENUE LOCALE FROM UNTIL LIMIT",
  "diff INPUT BLOCK AT BOOTH CLIP VENUE LOCALE FROM UNTIL LATER LIMIT",
  "window INPUT BLOCK AT BOOTH CLIP VENUE LOCALE FROM UNTIL VENUETWO LOCALETWO",
  "multi INPUT BLOCK AT BOOTH CLIP VENUE LOCALE FROM UNTIL LIMIT OTHERLOCALE...",
  "venues INPUT BLOCK AT BOOTH VENUE LOCALE LIMIT",
  "inventory INPUT BLOCK AT BOOTH LIMIT",
  "contests INPUT BLOCK AT BOOTH TYPE LIMIT",
  "raw INPUT BLOCK AT SOURCE FROM UNTIL LIMIT",
  "byte INPUT BLOCK AT SOURCE OFFSET",
  "translator INPUT BLOCK AT BOOTH TRANSLATOR LIMIT",
  "calendar INPUT BLOCK AT PROGRAM LIMIT",
  "hours INPUT BLOCK AT PROGRAM FROM UNTIL LIMIT",
  "make INPUT BLOCK AT BOOTH CLIP VENUE LOCALE FROM UNTIL RECEIPT",
  "replay INPUT BLOCK AT RECEIPT",
  "bundle INPUT BLOCK AT REQUESTS BYTES",
  "source-types INPUT BLOCK AT SOURCE LIMIT",
  "changes INPUT BLOCK AT BOOTH LATER LIMIT",
  "chapters INPUT BLOCK AT BOOTH CLIP VENUE LOCALE LIMIT",
  "conflicts INPUT BLOCK AT BOOTH VENUE LOCALE LIMIT",
  "trace INPUT BLOCK AT BOOTH CLIP VENUE LOCALE FROM UNTIL POINT",
  "permit-venues INPUT BLOCK AT BOOTH LOCALE LIMIT",
  "captions INPUT BLOCK AT BOOTH CLIP LOCALE LIMIT",
  "receipt-diff OLD NEW LIMIT",
  "booths INPUT BLOCK AT VENUE LOCALE LIMIT",
  "stage INPUT BLOCK AT BOOTH VENUE LOCALE LIMIT BYTES",
  "locale-proof INPUT BLOCK AT BOOTH CLIP VENUE LOCALE...",
].join("\n");

function number(raw: string, max: number, label: string, min = 0) {
  if (!/^(0|[1-9][0-9]{0,9})$/.test(raw)) throw new RangeError("invalid " + label);
  return count(Number(raw), min, max, label);
}

const limit = (text: string, max = 200) => number(text, max, "view limit", 1);
const time = (text: string) => number(text, MAX_AT, "observation time");
const offset = (text: string) => number(text, MAX_SOURCE, "physical position");

function request(args: string[]): Request {
  const [booth, clip, venue, locale, start, stop] = args;
  const from = number(start, MAX_CLIP - 1, "clip window start");
  return { booth: code(booth), clip: code(clip), venue: code(venue), locale: language(locale), from,
    until: number(stop, MAX_CLIP, "clip window end", from + 1) };
}

function kind(raw: string): Event["type"] {
  if (raw === "clip" || raw === "heading" || raw === "segment" || raw === "permit" || raw === "cue") return raw;
  throw new RangeError("invalid document type");
}

export async function run(args: string[]) {
  const [action, manifest, chunk, date, ...params] = args;
  if (!action || action === "--help") return help;
  if (action === "receipt-diff") return compareReceipts(await readJson(manifest), await readJson(chunk), limit(date));
  const width = number(chunk, 65_536, "read block", 1);
  const { archive, verify } = await openArchive(await readJson(manifest), width);
  const when = time(date);
  const view = archive.view(when);
  switch (action) {
    case "screen": return plan(view, request(params), limit(params[6], 400));
    case "diff": return difference(view, archive.view(time(params[6])), request(params), limit(params[7]));
    case "window": {
      const base = request(params);
      return compareWindows(view, base, { ...base, venue: code(params[6]), locale: language(params[7]) });
    }
    case "multi": {
      const { locale, ...scope } = request(params);
      return translatedCoverage(view, scope, [locale, ...params.slice(7)], limit(params[6], 100));
    }
    case "venues": return venueChecklist(view, params[0], params[1], params[2], limit(params[3], 100));
    case "inventory": return inventory(view, params[0], limit(params[1]));
    case "contests": return competingEditions(view, params[0], kind(params[1]), limit(params[2]));
    case "translator": return summarizeTranslator(view, params[0], params[1], limit(params[2]));
    case "source-types": return sourceTypes(view, params[0], limit(params[1]));
    case "changes": return viewChanges(view, archive.view(time(params[1])), params[0], limit(params[2]));
    case "chapters": return chapters(view, params[0], params[1], params[2], params[3], limit(params[4]));
    case "conflicts": return venueConflicts(view, params[0], params[1], params[2], limit(params[3]));
    case "trace": return traceShowing(view, request(params), number(params[6], MAX_CLIP - 1, "clip point"));
    case "permit-venues": return permissionsByVenue(view, params[0], params[1], limit(params[2]));
    case "captions": return captionRegister(view, params[0], params[1], params[2], limit(params[3]));
    case "booths": return byBooth(view, params[0], params[1], limit(params[2]));
    case "stage": return venueSources(view, params[0], params[1], params[2], limit(params[3]),
      number(params[4], 8 * 1024 * 1024, "staging allowance", 1));
    case "locale-proof": return localeProof(view, params[0], params[1], params[2], params.slice(3));
    case "raw": return sourceRanges(view, params[0], offset(params[1]), offset(params[2]), limit(params[3], 250));
    case "byte": return inspectByte(view, params[0], offset(params[1]));
    case "calendar": return calendar(view, scheduleRows(await readJson(params[0])), limit(params[1]));
    case "hours": return planHours(view, scheduleRows(await readJson(params[0])), time(params[1]), time(params[2]), limit(params[3], 100));
    case "replay": return checkReceipt(await readJson(params[0]), cutoff => archive.view(cutoff), verify);
    case "make": {
      const booked = issue(view, request(params), when);
      if (!booked.issued) return booked;
      await writeFile(params[6], JSON.stringify(booked.receipt) + "\n", { flag: "wx" });
      return { issued: true, output: params[6], text: booked.text, stamp: booked.receipt.stamp };
    }
    case "bundle": {
      const allowance = number(params[1], 6 * 1024 * 1024, "bundle bytes", 1);
      const packet = packageSlate(view, when, slateRequests(await readJson(params[0])), allowance);
      return { ...packet, verification: await verifySlate(packet, cutoff => archive.view(cutoff), verify) };
    }
    default: throw new RangeError(help);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await run(process.argv.slice(2));
    process.stdout.write((typeof result === "string" ? result : JSON.stringify(result, null, 2)) + "\n");
  } catch (error) {
    process.exitCode = 1;
    process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
  }
}
