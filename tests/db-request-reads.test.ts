/**
 * One request reads the same rows once; a write in between drops them, and
 * nothing is shared between requests.
 */
import { describe, expect, it } from "vitest";
import {
  forgetRequestReads,
  readOncePerRequest,
  withRequestReads,
} from "../src/server/db/request-reads.js";
import { appDatabase, newAccount } from "./fixtures/arnold-db.js";

describe("reads of one request", () => {
  it("fetches once inside a request and every time outside of one", async () => {
    const owner = {};
    let fetched = 0;
    const fetch = async () => ++fetched;
    expect(await readOncePerRequest(owner, "k", fetch)).toBe(1);
    expect(await readOncePerRequest(owner, "k", fetch)).toBe(2);
    await withRequestReads(async () => {
      expect(await readOncePerRequest(owner, "k", fetch)).toBe(3);
      expect(await readOncePerRequest(owner, "k", fetch)).toBe(3);
      // Another key and another owner are separate.
      expect(await readOncePerRequest(owner, "other", fetch)).toBe(4);
      expect(await readOncePerRequest({}, "k", fetch)).toBe(5);
      forgetRequestReads(owner);
      expect(await readOncePerRequest(owner, "k", fetch)).toBe(6);
    });
    // The next request starts empty.
    await withRequestReads(async () => {
      expect(await readOncePerRequest(owner, "k", fetch)).toBe(7);
    });
  });

  it("does not keep a failed fetch", async () => {
    const owner = {};
    let calls = 0;
    await withRequestReads(async () => {
      await expect(
        readOncePerRequest(owner, "k", async () => {
          calls++;
          throw new Error("kaputt");
        }),
      ).rejects.toThrow("kaputt");
      expect(await readOncePerRequest(owner, "k", async () => ++calls)).toBe(2);
    });
  });

  it("hands every reader its own objects and shows a write at once", async () => {
    const db = appDatabase();
    try {
      const account = await newAccount(db);
      let statements = 0;
      db.pool.on("connect", (client) => {
        const query = client.query.bind(client) as (...a: unknown[]) => unknown;
        (client as unknown as { query: unknown }).query = (...a: unknown[]) => {
          statements++;
          return query(...a);
        };
      });
      await withRequestReads(async () => {
        const first = await account.store.read();
        const before = statements;
        const second = await account.store.read();
        expect(statements).toBe(before);
        expect(second).toEqual(first);
        expect(second).not.toBe(first);
        expect(second.exercises).not.toBe(first.exercises);
        const exercise = first.exercises[0]!;
        await account.store.write(async (tx) => {
          await tx.commit({
            requestId: "request-reads-test",
            fingerprint: "request-reads-test",
            actor: account.userId,
            changes: [
              {
                table: "exercises",
                before: exercise,
                after: {
                  ...exercise,
                  name_de: "Nach dem Schreiben",
                  row_revision: exercise.row_revision + 1,
                },
              },
            ],
            audit: [],
            result: { workout: null, sets: [], exercise: null, warnings: [] },
          });
        });
        const after = await account.store.read();
        expect(
          after.exercises.find((e) => e.exercise_id === exercise.exercise_id)
            ?.name_de,
        ).toBe("Nach dem Schreiben");
      });
    } finally {
      await db.close();
    }
  });
});
