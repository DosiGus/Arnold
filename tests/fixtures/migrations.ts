/**
 * Derives migration versions and rollback scripts from db/migrations and
 * db/rollback, so a new migration costs only its own db-* test file.
 */
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";

const NAME = /^(\d{3})_[a-z0-9_]+\.sql$/;
const root = resolve(import.meta.dirname, "../..");

/** Version numbers of all files in db/migrations, ascending. */
export function migrationVersions(directory = resolve(root, "db/migrations")) {
  return readdirSync(directory)
    .map((file) => NAME.exec(file)?.[1])
    .filter((v): v is string => v !== undefined)
    .map(Number)
    .sort((a, b) => a - b);
}

export const LATEST_MIGRATION = Math.max(...migrationVersions());

/** [n, …, LATEST_MIGRATION], as `migrate` reports them. */
export function versionsFrom(n: number): number[] {
  return migrationVersions().filter((version) => version >= n);
}

export function rollbackScript(version: number): string {
  const file = `${String(version).padStart(3, "0")}_down.sql`;
  return readFileSync(resolve(root, "db/rollback", file), "utf8");
}

/**
 * Runs NNN_down.sql from LATEST_MIGRATION downwards until the schema is at
 * `version` (the scripts of version+1 … LATEST_MIGRATION have run).
 */
export async function rollbackTo(url: string, version: number): Promise<void> {
  for (let v = LATEST_MIGRATION; v > version; v--) {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      await client.query(rollbackScript(v));
    } finally {
      await client.end();
    }
  }
}

/**
 * Applies only the migrations up to and including `version` (copied to a
 * temporary directory), so a test can snapshot the schema at that point.
 */
export async function migrateThrough(
  url: string,
  version: number,
): Promise<number[]> {
  const { mkdtempSync, copyFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { migrate } = await import("../../src/server/db/migrate");
  const directory = mkdtempSync(resolve(tmpdir(), "arnold-migrations-"));
  try {
    for (const file of readdirSync(resolve(root, "db/migrations"))) {
      const v = NAME.exec(file)?.[1];
      if (v !== undefined && Number(v) <= version)
        copyFileSync(
          resolve(root, "db/migrations", file),
          resolve(directory, file),
        );
    }
    return await migrate(url, directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
