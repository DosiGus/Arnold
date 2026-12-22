/**
 * Arnold's version, from package.json: the one number `/health`, the MCP
 * server and the plugin (plugins/arnold/plugin.json, kept equal by a test)
 * report. Read once at start; a missing or malformed file stops the start.
 */
import { readFileSync } from "node:fs";

const manifest = JSON.parse(
  // src/server and dist/server both sit two levels below package.json.
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
) as { version?: unknown };

if (
  typeof manifest.version !== "string" ||
  !/^\d+\.\d+\.\d+$/.test(manifest.version)
)
  throw new Error("package.json nennt keine gültige Version (x.y.z).");

export const ARNOLD_VERSION: string = manifest.version;
