/**
 * The exercise animations: short loops and their still pictures, served from
 * `public/exercises`. They are the only files a card loads after it is open,
 * and they come from Arnold's own address; nothing about the user is sent
 * along or kept.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Express } from "express";
import { EXERCISE_MEDIA } from "../shared/exercise-media.js";

const FILE = /^([a-z0-9]+(?:[-_][a-z0-9]+)*)\.(mp4|webp)$/;

/** Exercise id to a short hash over both files. A half pair is an error. */
export function exerciseMediaTags(dir: string): Record<string, string> {
  const files = readdirSync(dir).filter((f) => FILE.test(f));
  const ids = [...new Set(files.map((f) => FILE.exec(f)![1]!))].sort();
  return Object.fromEntries(
    ids.map((id) => {
      const hash = createHash("sha256");
      for (const kind of ["mp4", "webp"])
        hash.update(readFileSync(resolve(dir, `${id}.${kind}`)));
      return [id, hash.digest("hex").slice(0, 8)];
    }),
  );
}

export const mediaModule = (tags: Record<string, string>) =>
  `/**
 * The exercises with an animation, and the version of its files. Written by
 * \`scripts/exercise-media.ts\` from \`public/exercises\`; do not edit by hand.
 */
export const EXERCISE_MEDIA: Readonly<Record<string, string>> = {
${Object.entries(tags)
  .map(
    ([id, tag]) =>
      `  ${/^[a-z][a-z0-9_]*$/.test(id) ? id : `"${id}"`}: "${tag}",\n`,
  )
  .join("")}};
`;

/**
 * `/exercises/<exercise_id>.mp4` and `.webp`. Only files in the list are ever
 * sent. The address carries the version (`?v=`), so a browser may keep the
 * file for good; without the current version it is kept only briefly.
 */
export function registerExerciseMedia(app: Express, root: string) {
  app.get("/exercises/:file", (req, res) => {
    const match = FILE.exec(req.params.file);
    const tag =
      match && Object.hasOwn(EXERCISE_MEDIA, match[1]!)
        ? EXERCISE_MEDIA[match[1]!]
        : undefined;
    const missing = () =>
      res
        .status(404)
        .type("text/plain; charset=utf-8")
        .send("Diese Animation gibt es nicht.");
    if (!tag) return void missing();
    // The card runs in ChatGPT, on another origin.
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    res.sendFile(
      resolve(root, "public/exercises", match![0]),
      {
        dotfiles: "allow",
        headers: {
          "Cache-Control":
            req.query.v === tag
              ? "public, max-age=31536000, immutable"
              : "public, max-age=300",
        },
      },
      (error) => {
        if (error && !res.headersSent) missing();
      },
    );
  });
}
