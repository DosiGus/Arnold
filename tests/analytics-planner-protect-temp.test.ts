/**
 * W6-08 (ARN-WP): temporary protected areas (F100, R-F100-03 .. -05). All
 * values invented. Day 1 is the day the area was set; it holds on days 1 to
 * 14 and is gone on day 15 (`tempExpiryLocal`).
 */
import { describe, expect, it } from "vitest";
import { PROTECT_AREA_TEMP_DAYS } from "../src/analytics/planner/constants";
import {
  activeTempAreas,
  addTempArea,
  releaseTempArea,
  tempAreaNotes,
  tempExpiryLocal,
  type TempProtectEntry,
} from "../src/analytics/planner/protect-temp";

const knee: TempProtectEntry = { area: "knee", set_local: "2026-12-01" };

describe("tempExpiryLocal", () => {
  it("is the set day plus 14 calendar days", () => {
    expect(PROTECT_AREA_TEMP_DAYS).toBe(14);
    expect(tempExpiryLocal(knee)).toBe("2026-12-15");
  });

  it("counts calendar days across month and year changes", () => {
    expect(tempExpiryLocal({ area: "hip", set_local: "2026-12-25" })).toBe(
      "2027-01-08",
    );
    expect(tempExpiryLocal({ area: "hip", set_local: "2026-02-20" })).toBe(
      "2026-03-06",
    );
    // leap year
    expect(tempExpiryLocal({ area: "hip", set_local: "2028-02-20" })).toBe(
      "2028-03-05",
    );
  });
});

describe("activeTempAreas", () => {
  it("holds on day 14 and is gone on day 15", () => {
    expect(activeTempAreas([knee], "2026-12-01")).toEqual(["knee"]); // day 1
    expect(activeTempAreas([knee], "2026-12-14")).toEqual(["knee"]); // day 14
    expect(activeTempAreas([knee], "2026-12-15")).toEqual([]); // day 15
    expect(activeTempAreas([knee], "2027-01-30")).toEqual([]);
  });

  it("an entry dated after today is not active yet", () => {
    expect(activeTempAreas([knee], "2026-11-30")).toEqual([]);
  });

  it("is sorted and without duplicates", () => {
    const entries: TempProtectEntry[] = [
      { area: "shoulder", set_local: "2026-12-10" },
      { area: "ankle", set_local: "2026-12-11" },
      { area: "shoulder", set_local: "2026-12-12" },
    ];
    expect(activeTempAreas(entries, "2026-12-13")).toEqual([
      "ankle",
      "shoulder",
    ]);
  });

  it("works over the year change", () => {
    const e: TempProtectEntry = { area: "neck", set_local: "2026-12-25" };
    expect(activeTempAreas([e], "2027-01-07")).toEqual(["neck"]); // day 14
    expect(activeTempAreas([e], "2027-01-08")).toEqual([]);
  });

  it("rejects a date that is no calendar day", () => {
    expect(() => activeTempAreas([knee], "2026-13-01")).toThrow(RangeError);
  });
});

describe("addTempArea / releaseTempArea", () => {
  it("renews instead of doubling", () => {
    const once = addTempArea([], "knee", "2026-12-01");
    const again = addTempArea(once, "knee", "2026-12-10");
    expect(again).toEqual([{ area: "knee", set_local: "2026-12-10" }]);
    expect(activeTempAreas(again, "2026-12-20")).toEqual(["knee"]);
  });

  it("keeps other areas, sorted, and does not change the input", () => {
    const before: TempProtectEntry[] = [
      { area: "wrist", set_local: "2026-12-02" },
    ];
    const after = addTempArea(before, "elbow", "2026-12-03");
    expect(after.map((e) => e.area)).toEqual(["elbow", "wrist"]);
    expect(before).toHaveLength(1);
  });

  it("the user lifts an area at any time", () => {
    const entries = addTempArea([knee], "hip", "2026-12-02");
    expect(releaseTempArea(entries, "knee")).toEqual([
      { area: "hip", set_local: "2026-12-02" },
    ]);
    expect(releaseTempArea(entries, "neck")).toEqual(entries);
  });
});

describe("tempAreaNotes", () => {
  it("R-F100-05: advice only from day 8", () => {
    expect(tempAreaNotes([knee], "2026-12-07", {})).toEqual([]); // day 7
    const day8 = tempAreaNotes([knee], "2026-12-08", {});
    expect(day8).toHaveLength(1);
    expect(day8[0]).toMatchObject({
      area: "knee",
      note: "advise_check_after_7_days",
    });
    expect(day8[0]!.message_de).toMatch(/ärztlich/);
  });

  it("R-F100-04: may be lifted after two pain-free sessions, never by itself", () => {
    expect(tempAreaNotes([knee], "2026-12-03", { knee: 1 })).toEqual([]);
    const two = tempAreaNotes([knee], "2026-12-03", { knee: 2 });
    expect(two.map((n) => n.note)).toEqual(["may_release_after_2_pain_free"]);
    expect(activeTempAreas([knee], "2026-12-03")).toEqual(["knee"]);
  });

  it("no notes for lapsed areas; texts name no diagnosis", () => {
    expect(tempAreaNotes([knee], "2026-12-15", { knee: 5 })).toEqual([]);
    const all = tempAreaNotes(
      [
        { area: "lower_back", set_local: "2026-12-01" },
        { area: "shoulder", set_local: "2026-12-01" },
      ],
      "2026-12-10",
      { shoulder: 3 },
    );
    expect(all.map((n) => `${n.area}:${n.note}`)).toEqual([
      "lower_back:advise_check_after_7_days",
      "shoulder:advise_check_after_7_days",
      "shoulder:may_release_after_2_pain_free",
    ]);
    for (const n of all)
      expect(n.message_de).not.toMatch(
        /Diagnose|Sehne|Riss|Entzündung|Bandscheibe/i,
      );
  });
});
