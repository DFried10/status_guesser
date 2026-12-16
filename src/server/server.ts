import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { friendNames, loadStatuses, makeRedactor, toPublic, type Status } from "./statuses.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PUBLIC_DIR = path.join(ROOT, "public");
const DATA_DIR = path.resolve(process.env.DATA_DIR ?? ROOT);
const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? "0.0.0.0";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

// Re-scan the data folder at most every few seconds, so new friends/statuses
// show up without restarting the server.
let cache: { at: number; byId: Map<string, Status>; avatars: Map<string, string> } | null = null;
let lastWarnings = "";
async function load(): Promise<NonNullable<typeof cache>> {
  if (!cache || Date.now() - cache.at > 5000) {
    const { statuses, warnings, avatars } = await loadStatuses(DATA_DIR);
    const w = warnings.join("\n");
    if (w && w !== lastWarnings) console.warn(w);
    lastWarnings = w;
    cache = { at: Date.now(), byId: new Map(statuses.map((s) => [s.id, s])), avatars };
  }
  return cache;
}
const getStatuses = async () => (await load()).byId;

function sendJson(res: http.ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function sendFile(res: http.ServerResponse, filePath: string, cacheControl: string): Promise<void> {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error("not a file");
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(filePath).toLowerCase()] ?? "application/octet-stream",
      "Content-Length": info.size,
      "Cache-Control": cacheControl,
    });
    createReadStream(filePath).pipe(res);
  } catch {
    sendJson(res, 404, { error: "not found" });
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://localhost");
    const p = url.pathname;

    // Statuses with the author removed and their name blanked out, so nobody can peek in dev tools.
    if (p === "/api/statuses") {
      const all = [...(await getStatuses()).values()];
      const redact = makeRedactor(friendNames(all));
      const statuses = all.map((s) => toPublic(s, redact));
      const friends = [...new Set(all.map((s) => s.author))].sort();
      return sendJson(res, 200, { statuses, friends });
    }

    const reveal = p.match(/^\/api\/reveal\/([a-f0-9]+)$/);
    if (reveal) {
      const s = (await getStatuses()).get(reveal[1]);
      return s ? sendJson(res, 200, s) : sendJson(res, 404, { error: "not found" });
    }

    // Profile photos, only requested by the page after Reveal.
    const avatar = p.match(/^\/api\/avatar\/([a-f0-9]+)$/);
    if (avatar) {
      const file = (await load()).avatars.get(avatar[1]);
      return file ? sendFile(res, file, "no-cache") : sendJson(res, 404, { error: "not found" });
    }

    // Static files from /public (no path traversal).
    const rel = p === "/" ? "index.html" : decodeURIComponent(p).replace(/^\/+/, "");
    const filePath = path.resolve(PUBLIC_DIR, rel);
    if (!filePath.startsWith(PUBLIC_DIR + path.sep)) return sendJson(res, 404, { error: "not found" });
    return sendFile(res, filePath, "no-cache");
  } catch (err) {
    console.error(err);
    if (!res.headersSent) sendJson(res, 500, { error: "server error" });
  }
});

server.listen(PORT, HOST, async () => {
  const n = (await getStatuses()).size;
  console.log(`Status Guesser on http://${HOST}:${PORT} — ${n} statuses from ${DATA_DIR}`);
});
