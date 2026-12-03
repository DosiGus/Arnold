import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { EXPECTED_SCHEMA_VERSION } from "../src/server/db/database";

const NAME = /^(\d{3})_[a-z0-9_]+\.sql$/;
const migrations = readdirSync(new URL("../db/migrations/", import.meta.url))
  .filter((file) => NAME.test(file))
  .sort();
const versions = migrations.map((file) => Number(NAME.exec(file)![1]));
const rollbacks = readdirSync(new URL("../db/rollback/", import.meta.url))
  .filter((file) => file.endsWith(".sql"))
  .sort();

describe("migration chain", () => {
  test("every file in db/migrations follows NNN_name.sql", () => {
    expect(
      readdirSync(new URL("../db/migrations/", import.meta.url)).filter(
        (file) => !NAME.test(file),
      ),
    ).toEqual([]);
  });

  test("the numbers are gapless from 001", () => {
    expect(versions).toEqual(versions.map((_, index) => index + 1));
  });

  test("EXPECTED_SCHEMA_VERSION equals the highest migration number", () => {
    expect(EXPECTED_SCHEMA_VERSION).toBe(Math.max(...versions));
  });

  test("every migration from 004 on has a NNN_down.sql", () => {
    const needed = versions
      .filter((version) => version >= 4)
      .map((version) => `${String(version).padStart(3, "0")}_down.sql`);
    expect(rollbacks).toEqual(needed);
  });

  test("every rollback script guards itself against a second run", () => {
    for (const file of rollbacks)
      expect(
        readFileSync(
          new URL(`../db/rollback/${file}`, import.meta.url),
          "utf8",
        ),
        file,
      ).toMatch(/not applied/);
  });
});
