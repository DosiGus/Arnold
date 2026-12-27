/**
 * The page behind the card's download button. ChatGPT's card cannot save a
 * file, so it opens this page in the user's browser.
 *
 * Opening the page only shows a button; the file comes with the POST behind
 * it, so a link preview or a scanner that fetches the address gets no data.
 * The code in the address is the only proof (see ExportLinks). A wrong or
 * expired one gets the same answer.
 */
import express, { type Express, type Response } from "express";
import { gunzip } from "node:zlib";
import { promisify } from "node:util";
import type { DatabaseArnoldRuntime } from "../db/runtime.js";
import { localDayOf } from "../reference-day.js";
import { logServerError } from "../tool-log.js";

export const EXPORT_PATH = "/datenkopie";

const CODE = /^[A-Za-z0-9_-]{43}$/;
const codeOf = (value: unknown): string | undefined =>
  typeof value === "string" && CODE.test(value) ? value : undefined;

const STYLE = `:root{color-scheme:light dark}body{margin:0;font:16px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;background:Canvas;color:CanvasText}main{max-width:32rem;margin:0 auto;padding:3rem 1.25rem}h1{font-size:1.5rem;line-height:1.2;margin:0 0 1rem}button{font:inherit;font-weight:600;width:100%;min-height:3rem;border:0;border-radius:.75rem;background:CanvasText;color:Canvas;cursor:pointer;margin-top:.5rem}button:focus-visible{outline:3px solid Highlight;outline-offset:2px}`;

function sendPage(
  res: Response,
  status: number,
  title: string,
  body: string,
): void {
  res.status(status);
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  );
  // Keeps the code out of other sites' logs; the own form still sends its
  // origin, which the server's origin check needs.
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("X-Robots-Tag", "noindex");
  res
    .type("html")
    .send(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Arnold – ${title}</title><style>${STYLE}</style></head><body><main><h1>${title}</h1>${body}</main></body></html>`,
    );
}

const sendExpired = (res: Response) =>
  sendPage(
    res,
    404,
    "Link abgelaufen",
    "<p>Dieser Link gilt nicht mehr. Hol dir in ChatGPT einen neuen: Schreib „Ich möchte eine Kopie meiner Arnold-Daten“.</p>",
  );

export function mountExportPage(
  app: Express,
  { runtime }: { runtime: DatabaseArnoldRuntime },
): void {
  app.get(EXPORT_PATH, (req, res) => {
    const code = codeOf(req.query.code);
    if (!code || !runtime.exportLinks.valid(code)) return sendExpired(res);
    // The pattern above admits no character with a meaning in HTML.
    sendPage(
      res,
      200,
      "Deine Datenkopie",
      `<p>Die Datei enthält alles, was Arnold über dich speichert, auch Gesundheitsdaten. Lade sie nur auf ein eigenes Gerät.</p><form method="post" action="${EXPORT_PATH}"><input type="hidden" name="code" value="${code}"><button type="submit">Datei herunterladen</button></form><p>Format: JSON. Der Link gilt 10 Minuten.</p>`,
    );
  });
  app.post(
    EXPORT_PATH,
    express.urlencoded({ extended: false, limit: "2kb", parameterLimit: 5 }),
    async (req, res) => {
      const code = codeOf((req.body as { code?: unknown } | undefined)?.code);
      const createdAt = new Date();
      let copy: Buffer | undefined;
      try {
        copy = code ? await runtime.dataCopy(code, createdAt) : undefined;
      } catch (error) {
        logServerError("data export failed", error);
        return sendPage(
          res,
          503,
          "Das hat nicht geklappt",
          "<p>Deine Datenkopie ließ sich gerade nicht erstellen. Bitte versuch es in ein paar Minuten noch einmal.</p>",
        );
      }
      if (!copy) return sendExpired(res);
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="arnold-datenkopie-${localDayOf(createdAt, "Europe/Berlin")}.json"`,
      );
      res.vary("Accept-Encoding");
      if (req.acceptsEncodings("gzip")) {
        res.setHeader("Content-Encoding", "gzip");
        res.end(copy);
      } else res.end(await promisify(gunzip)(copy));
    },
  );
}
