/**
 * Packs plugins/arnold as a ZIP, in one of two variants:
 *
 *   npm run plugin:pack -- privat       own upload in ChatGPT
 *   npm run plugin:pack -- einreichung  submission in the OpenAI portal
 *
 * They differ because OpenAI wants opposite things. The private upload finds
 * the server only through `.app.json`; the portal refuses a package with it.
 * The private package leaves out what only the review reads (test cases,
 * countries, release notes). The source stays one folder.
 *
 * Writes only below dist/plugin and uploads nothing.
 */
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const PLUGIN_VARIANTS = ["privat", "einreichung"] as const;
export type PluginVariant = (typeof PLUGIN_VARIANTS)[number];

type Json = Record<string, any>;

const filesBelow = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? filesBelow(join(dir, entry.name))
      : [join(dir, entry.name)],
  );

/** The files of one variant: path in the ZIP → content. */
export function pluginPackage(
  source: string,
  variant: PluginVariant,
): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  for (const file of filesBelow(source)) {
    const path = relative(source, file).split("\\").join("/");
    if (path === "README.md" || path.endsWith(".DS_Store")) continue;
    if (path === ".app.json" && variant === "einreichung") continue;
    files.set(path, readFileSync(file));
  }
  const manifest = JSON.parse(files.get("plugin.json")!.toString()) as Json;
  const openai = manifest.extensions["com.openai"] as Json;
  if (variant === "einreichung") delete openai.apps;
  else {
    delete openai.review;
    delete openai.publication;
  }
  files.set(
    "plugin.json",
    Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`),
  );
  return files;
}

/** What the portal requires and the package does not have yet, in German. */
export function submissionGaps(files: Map<string, Buffer>): string[] {
  const read = (path: string) =>
    JSON.parse(files.get(path)!.toString()) as Json;
  const openai = read("plugin.json").extensions["com.openai"] as Json;
  const ui = openai.interface as Json;
  const server = Object.values(read("mcp.json").mcpServers as Json)[0] as Json;
  const auth = server.extensions["com.openai"].auth as Json;
  const gaps: string[] = [];
  for (const [key, name] of [
    ["logo", "Logo"],
    ["composerIcon", "Symbol für das Eingabefeld"],
  ])
    if (!ui[key]) gaps.push(`${name} (interface.${key})`);
    else if (!files.has(String(ui[key]).replace(/^\.\//, "")))
      gaps.push(`${name}: Datei ${ui[key]} fehlt`);
  if (!openai.review?.demo_recording_url)
    gaps.push("Adresse des Demo-Videos (review.demo_recording_url)");
  if (!auth.authorizationUrl || !auth.tokenUrl)
    gaps.push(
      "OAuth-Adressen der Produktionsumgebung (mcp.json: authorizationUrl, tokenUrl)",
    );
  if (new URL(server.url).hostname.endsWith(".run.app"))
    gaps.push(
      "eigene Domain (die Server-Adresse lässt sich nach der Einreichung nicht wechseln)",
    );
  return gaps;
}

function main() {
  const variant = process.argv[2] as PluginVariant;
  if (!PLUGIN_VARIANTS.includes(variant)) {
    console.error("Aufruf: npm run plugin:pack -- privat|einreichung");
    process.exit(2);
  }
  const files = pluginPackage("plugins/arnold", variant);
  const { version } = JSON.parse(files.get("plugin.json")!.toString()) as Json;
  const target = resolve("dist/plugin", `arnold-${version}-${variant}.zip`);
  const work = mkdtempSync(join(tmpdir(), "arnold-plugin-"));
  try {
    for (const [path, content] of files) {
      mkdirSync(dirname(join(work, path)), { recursive: true });
      writeFileSync(join(work, path), content);
    }
    mkdirSync(dirname(target), { recursive: true });
    rmSync(target, { force: true });
    execFileSync("zip", ["-X", "-q", target, ...[...files.keys()].sort()], {
      cwd: work,
      stdio: "inherit",
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  console.log(`${files.size} Dateien: ${target}`);
  const gaps = variant === "einreichung" ? submissionGaps(files) : [];
  if (gaps.length)
    console.log(
      `Noch nicht einreichungsreif, es fehlen:\n${gaps.map((g) => `- ${g}`).join("\n")}`,
    );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
