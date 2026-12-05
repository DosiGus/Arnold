import { describe, expect, test } from "vitest";
import { shortenRun } from "../src/analytics/running";

describe("shortenRun (R-F65-06)", () => {
  test("an easy run keeps 5 minutes of warming up and a shorter main part", () => {
    expect(shortenRun("base", 25)).toMatchObject({
      minutes: 25,
      run_type: "base",
      warmup_min: 5,
      main_min: 20,
      drop_repetitions: false,
      fits: true,
    });
  });
  test("a hard run keeps at least 8 minutes of warming up and drops repetitions", () => {
    expect(shortenRun("intervals", 30)).toMatchObject({
      run_type: "intervals",
      warmup_min: 8,
      main_min: 22,
      drop_repetitions: true,
    });
  });
  test("when it does not fit, a hard run becomes an easy run", () => {
    expect(shortenRun("tempo", 24)).toMatchObject({
      run_type: "base",
      warmup_min: 5,
      drop_repetitions: false,
    });
    expect(shortenRun("tempo", 25).run_type).toBe("tempo");
  });
  test("a long run at this length is an easy run", () => {
    expect(shortenRun("long", 30).run_type).toBe("base");
  });
  test("20 minutes still fit, 19 do not (no run is invented)", () => {
    expect(shortenRun("base", 20).fits).toBe(true);
    expect(shortenRun("base", 19)).toMatchObject({ fits: false, minutes: 19 });
    expect(shortenRun("intervals", 19).run_type).toBe("intervals");
  });
});
