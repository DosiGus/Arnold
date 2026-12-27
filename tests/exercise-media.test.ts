/** The exercise animations: complete, known to the catalog, and served alone. */
import { existsSync, statSync } from "node:fs";
import type { Server } from "node:http";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { exerciseMediaTags } from "../src/server/exercise-media";
import { createHttpApp } from "../src/server/http";
import { EXERCISE_CUES } from "../src/shared/exercise-cues";
import { EXERCISE_MEDIA } from "../src/shared/exercise-media";
import { starterExercise } from "../src/shared/exercise-starter-catalog";
import { MOBILITY_CATALOG } from "../src/shared/mobility-catalog";

const root = resolve(import.meta.dirname, "..");
const dir = resolve(root, "public/exercises");
const ids = Object.keys(EXERCISE_MEDIA);
const mobility = new Set<string>(MOBILITY_CATALOG.map((e) => e.id));

describe("the list of animations", () => {
  it("matches the files (else run scripts/exercise-media.ts)", () => {
    expect(EXERCISE_MEDIA).toEqual(exerciseMediaTags(dir));
  });

  it("names catalog exercises only, also for the cues", () => {
    expect(
      ids.filter((id) => !starterExercise(id) && !mobility.has(id)),
    ).toEqual([]);
    expect(
      Object.keys(EXERCISE_CUES).filter((id) => !ids.includes(id)),
    ).toEqual([]);
  });

  it("stays light: a card on a phone loads these", () => {
    const heavy = ids.filter(
      (id) =>
        statSync(resolve(dir, `${id}.mp4`)).size > 250_000 ||
        statSync(resolve(dir, `${id}.webp`)).size > 15_000,
    );
    expect(heavy).toEqual([]);
  });

  it("keeps the licences of the source beside the files", () => {
    expect(existsSync(resolve(dir, "LIZENZEN.txt"))).toBe(true);
  });
});

describe("/exercises", () => {
  let http: Server;
  let base: string;
  beforeAll(async () => {
    http = createHttpApp({ root, env: {} }).listen(0, "127.0.0.1");
    await new Promise<void>((done) => http.once("listening", done));
    base = `http://127.0.0.1:${(http.address() as { port: number }).port}/exercises`;
  });
  afterAll(async () => {
    http.closeAllConnections();
    await new Promise<void>((done) => http.close(() => done()));
  });

  it("sends a loop to the card on another origin, in parts if asked", async () => {
    const id = ids[0]!;
    const res = await fetch(`${base}/${id}.mp4?v=${EXERCISE_MEDIA[id]}`, {
      headers: { range: "bytes=0-99" },
    });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-type")).toBe("video/mp4");
    expect(res.headers.get("cross-origin-resource-policy")).toBe(
      "cross-origin",
    );
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect((await res.arrayBuffer()).byteLength).toBe(100);
  });

  it("does not let an old address stick", async () => {
    const res = await fetch(`${base}/${ids[0]}.webp?v=00000000`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    await res.arrayBuffer();
  });

  it("sends nothing outside the list", async () => {
    for (const path of [
      "LIZENZEN.txt",
      "constructor.mp4",
      "gibt-es-nicht.mp4",
      `${ids[0]}.mov`,
      "..%2Flegal%2Fdatenschutz.html",
    ])
      expect((await fetch(`${base}/${path}`)).status, path).toBe(404);
  });
});
