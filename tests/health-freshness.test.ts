import { describe, expect, it } from "vitest";
import {
  healthFreshness,
  healthValuesCurrent,
  newestHeartDay,
  type HealthFetchInput,
} from "../src/analytics/health-freshness";
import { HealthFreshnessSchema } from "../src/shared/health-contract";
import { healthNotices } from "../src/views/model/health";

const TODAY = "2026-12-22";
const input = (extra: Partial<HealthFetchInput> = {}): HealthFetchInput => ({
  last_outcome: "ok",
  last_success_date: TODAY,
  last_value_date: TODAY,
  key_expires_on: null,
  ...extra,
});
const notices = (extra: Partial<HealthFetchInput>) =>
  healthNotices(
    HealthFreshnessSchema.parse(healthFreshness(input(extra), TODAY)),
  );

describe("health freshness", () => {
  it("counts today and yesterday as current, older and unknown not", () => {
    expect(healthValuesCurrent(TODAY, TODAY)).toBe(true);
    expect(healthValuesCurrent("2026-12-21", TODAY)).toBe(true);
    expect(healthValuesCurrent("2026-12-20", TODAY)).toBe(false);
    expect(healthValuesCurrent(null, TODAY)).toBe(false);
  });

  it("ignores days without a heart value and days after the reference", () => {
    const night = (local_date: string, resting_hr_bpm: number | null) => ({
      local_date,
      hrv_last_night_ms: null,
      resting_hr_bpm,
    });
    expect(
      newestHeartDay(
        [
          night("2026-12-18", 50),
          night("2026-12-21", null),
          night("2026-12-23", 50),
        ],
        TODAY,
      ),
    ).toBe("2026-12-18");
  });

  it("says nothing when all is well or nothing is known", () => {
    expect(healthNotices(undefined)).toEqual([]);
    expect(notices({})).toEqual([]);
    expect(
      notices({
        last_outcome: null,
        last_success_date: null,
        last_value_date: null,
      }),
    ).toEqual([]);
  });

  it("names stale values with their date", () => {
    expect(notices({ last_value_date: "2026-12-18" })).toEqual([
      {
        warning: true,
        text: "Von deiner Uhr kommen keine neuen Werte an. Bitte synchronisiere sie mit Garmin Connect. Die Werte vom 18. Dez. sind die letzten.",
      },
    ]);
  });

  it.each(["rate_limited", "upstream_error", "network_error"])(
    "names a failed fetch (%s)",
    (last_outcome) => {
      const [n] = notices({ last_outcome });
      expect(n!.warning).toBe(true);
      expect(n!.text).toContain("Abruf bei Garmin hat nicht geklappt");
    },
  );

  it.each(["key_expired", "key_invalid"])(
    "a refused key (%s) is one warning, without counting days",
    (last_outcome) => {
      const all = notices({ last_outcome, key_expires_on: "2027-03-01" });
      expect(all).toHaveLength(1);
      expect(all[0]!.text).toContain("nimmt den Schlüssel nicht mehr an");
    },
  );

  it.each([
    ["2027-01-06", true, "nur noch 15 Tage", false],
    ["2027-01-05", true, "nur noch 14 Tage", true],
    ["2026-12-23", true, "nur noch 1 Tag (bis 23. Dez.)", true],
    ["2026-12-22", true, "läuft heute ab", true],
  ])("key until %s", (key_expires_on, _known, text, warning) => {
    const [n] = notices({ key_expires_on, last_success_date: "2026-12-21" });
    expect(n!.warning).toBe(warning);
    if (warning) expect(n!.text).toContain(text);
    else expect(n!.text).toBe("Dein Garmin-Schlüssel gilt noch 15 Tage.");
  });

  it("an expired key is named; a fetch after the date proves the date wrong", () => {
    const expired = { key_expires_on: "2026-12-20" };
    expect(
      notices({ ...expired, last_success_date: "2026-12-20" })[0]!.text,
    ).toContain("am 20. Dez. abgelaufen");
    expect(notices(expired)).toEqual([]);
  });
});
