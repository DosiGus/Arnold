/**
 * Writes `src/shared/exercise-media.ts` from the files in `public/exercises`.
 * Run it after adding or replacing an animation:
 *
 *   npx tsx scripts/exercise-media.ts
 *
 * Each exercise is a pair: `<exercise_id>.mp4` (a short loop without sound)
 * and `<exercise_id>.webp` (its first frame).
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  exerciseMediaTags,
  mediaModule,
} from "../src/server/exercise-media.js";

const root = resolve(import.meta.dirname, "..");
const tags = exerciseMediaTags(resolve(root, "public/exercises"));
writeFileSync(resolve(root, "src/shared/exercise-media.ts"), mediaModule(tags));
console.log(`${Object.keys(tags).length} Übungen mit Animation.`);
