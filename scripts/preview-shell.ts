/**
 * Tiny card document for the ChatGPT preview. It never changes, so ChatGPT's
 * cached copy is always current: it loads the latest build from the preview
 * server on every open and reloads itself when a new build appears.
 */
export function liveShell(origin: string, kind: string): string {
  const base = `${origin}/_arnold_live/${kind}`;
  return `<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0"><script>
(async () => {
  const base = ${JSON.stringify(base)};
  let seen = "";
  try {
    seen = await (await fetch(base + "/version", { cache: "no-store" })).text();
    const html = await (await fetch(base + "/bundle", { cache: "no-store" })).text();
    document.open();
    document.write(html);
    document.close();
  } catch (e) {
    document.body.textContent = "Vorschau nicht erreichbar. Bitte neu laden.";
  }
  setInterval(async () => {
    try {
      const v = await (await fetch(base + "/version", { cache: "no-store" })).text();
      if (seen && v !== seen) location.reload();
    } catch (e) {}
  }, 2000);
})();
</script></body></html>`;
}
