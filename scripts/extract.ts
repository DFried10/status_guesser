/**
 * Turns screenshot images into structured Facebook posts, saved as <folder>/posts.json.
 *
 *   npm run extract            # only images not already in posts.json (keeps your manual edits)
 *   npm run extract -- --force # redo every image
 *
 * Uses macOS's built-in Vision OCR (scripts/ocr.swift), so run this on a Mac.
 * The resulting posts.json files are what get deployed; the server never shows the raw images.
 * OCR isn't perfect: open posts.json and fix any typos by hand, or set "skip": true on a post.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

type OcrLine = { text: string; x: number; y: number; w: number; h: number };
type OcrResult = { file: string; width: number; height: number; lines: OcrLine[] };

export type Comment = { name: string; text: string };
export type Post = {
  source: string;
  name: string;
  date: string;
  text: string;
  likes: number;
  comments: number;
  commentList: Comment[];
  skip?: boolean;
  skipReason?: string;
};
type PostsFile = { posts: Post[] };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = path.resolve(process.env.DATA_DIR ?? ROOT);
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic"]);

const MONTH = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\\.?";
const DATE_RE = new RegExp(`^(${MONTH} \\d{1,2}(?:, \\d{4})?)`);
const COMMENT_HEADER_RE = /^(.+?)\s*[•·\-–.]\s*\d+\s*[ywdhm]\b/;
const STOP_RE =
  /^(Most relevant|All comments|Newest|View more comments|View \d+ more|View all|Comment as|See more|Preview can't be loaded|Write a comment|This space is yours|Share your thoughts|• Friends)/i;
// 2009-era layout: "Sara Fried updated her status." followed by "is go bengalss".
const UPDATED_RE = /^(.+?) updated (?:her|his|their) status\.?$/i;
// Facebook's "Liked by author" badge on comments.
const BY_AUTHOR_RE = /[•·\s]*(?:liked )?by author\s*$/i;

/** Saved as the date when the screenshot doesn't show one. */
const NO_DATE = "-";
// Mobile-app footer under a status: "Insights unavailable", "Create ad", "5 comments", "Like / Comment / Share".
const COMMENT_COUNT_RE = /^(\d+) comments?$/i;
const FOOTER_RE = /^(?:Insights unavailable\b.*|Create ad|(?:\S\s+)?(?:Like|Comment|Share|Send))$/i;
// "David Lugo + 6" = David Lugo and 6 others liked it.
const LIKERS_RE = /^\S.* \+ (\d+)$/;

/** A short line of icons/numbers like "Q 4", "12 a 3", "| 2[" — the like/comment bar. */
function isActionRow(t: string): boolean {
  return t.length <= 12 && (/\d/.test(t) || !/[a-z]{2,}/.test(t));
}

function parseActionRow(lines: OcrLine[]): { likes: number; comments: number } {
  let likes = 0;
  let comments = 0;
  const nums = lines.flatMap((l) =>
    [...l.text.matchAll(/\d+/g)].map((m) => ({
      n: Number(m[0]),
      // Line starts with an icon glyph (comment bubble) rather than a number -> it's the comment count.
      iconFirst: /^[^\d\s]/.test(l.text.trim()),
      x: l.x,
    })),
  );
  if (nums.length >= 2) {
    nums.sort((a, b) => a.x - b.x);
    likes = nums[0].n;
    comments = nums[1].n;
  } else if (nums.length === 1) {
    const [only] = nums;
    if (!only.iconFirst && only.x < 0.12) likes = only.n;
    else comments = only.n;
  }
  return { likes, comments };
}

function hasWords(t: string): boolean {
  return /[A-Za-z]{3,}/.test(t);
}

export function parsePosts(ocr: OcrResult, source: string): Post[] {
  const lines = ocr.lines
    .map((l) => ({ ...l, text: l.text.replace(BY_AUTHOR_RE, "").replace(/\s*[•·]\s*$/, "").trim() }))
    .filter((l) => l.text.length > 0);
  const dateIdx = lines.map((l, i) => (DATE_RE.test(l.text.trim()) ? i : -1)).filter((i) => i >= 0);

  // Find the name line belonging to each date: nearest line above, horizontally aligned, with real words.
  const nameIdx = dateIdx.map((d) => {
    for (let i = d - 1; i >= 0; i--) {
      if (hasWords(lines[i].text) && Math.abs(lines[i].x - lines[d].x) < 0.04) return i;
    }
    return -1;
  });

  // Cropped screenshot with no date line: treat the whole image as one post starting at the first line.
  if (dateIdx.length === 0 && lines.length > 0) {
    dateIdx.push(-1);
    nameIdx.push(-1);
  }

  const posts: Post[] = [];
  dateIdx.forEach((d, k) => {
    const end = k + 1 < dateIdx.length ? (nameIdx[k + 1] >= 0 ? nameIdx[k + 1] : dateIdx[k + 1]) : lines.length;
    const updated = lines.slice(d + 1, end).map((l) => UPDATED_RE.exec(l.text.trim())).find(Boolean);
    const rawName = updated ? updated[1] : nameIdx[k] >= 0 ? lines[nameIdx[k]].text.trim() : "";
    const date = d >= 0 ? DATE_RE.exec(lines[d].text.trim())![1] : NO_DATE;

    // "Megan Raddell • Alyse Brodhead" (or "▸") means Megan posted on Alyse's wall.
    const wall = rawName.split(/\s*[•▸►>]\s*/);
    const name = wall[0];

    const body: string[] = [];
    const actionRow: OcrLine[] = [];
    const commentList: Comment[] = [];
    let mode: "body" | "after" = "body";
    let commentX = 0;
    let inFooter = false;
    let footerLikes = 0;
    let footerComments = 0;

    for (let i = d + 1; i < end; i++) {
      const l = lines[i];
      const t = l.text.trim();
      if (!t) continue;

      const count = COMMENT_COUNT_RE.exec(t);
      if (commentList.length === 0 && (count || FOOTER_RE.test(t))) {
        mode = "after";
        inFooter = true;
        if (count) footerComments = Number(count[1]);
        continue;
      }
      if (inFooter && commentList.length === 0 && l.x < 0.12) {
        // Likes are bottom left: "David Lugo + 6", a bare number, or a single person's name.
        const likers = LIKERS_RE.exec(t);
        if (likers) footerLikes = Number(likers[1]) + 1;
        else if (/^\d+$/.test(t)) footerLikes = Number(t);
        else if (hasWords(t)) footerLikes = 1;
        continue;
      }

      const header = COMMENT_HEADER_RE.exec(t);
      if (header && hasWords(header[1])) {
        mode = "after";
        commentList.push({ name: header[1].trim(), text: "" });
        commentX = l.x;
        continue;
      }
      if (STOP_RE.test(t) || t === name) {
        mode = "after";
        if (commentList.length) commentList.push({ name: "", text: "" }); // ends the open comment
        continue;
      }
      if (UPDATED_RE.test(t)) {
        body.push(name); // old statuses read "Sara Fried is go bengalss"
        continue;
      }
      if (isActionRow(t)) {
        // Only the row right under the status is the like/comment bar; later ones are comment likes or keyboard keys.
        if (mode === "body" || (actionRow.length > 0 && Math.abs(l.y - actionRow[0].y) < 0.02)) actionRow.push(l);
        mode = "after";
        continue;
      }
      if (mode === "body") {
        if (l.x > 0.8) continue; // stray icons on the right edge
        body.push(t);
      } else if (commentList.length && commentList[commentList.length - 1].name && l.x > commentX - 0.03) {
        const c = commentList[commentList.length - 1];
        c.text = c.text ? `${c.text} ${t}` : t;
      }
    }

    const post: Post = {
      source,
      name,
      date,
      text: body.join(" ").replace(/\s+/g, " ").trim(),
      ...parseActionRow(actionRow),
      commentList: commentList.filter((c) => c.name && c.text),
    };
    if (inFooter) {
      post.likes = Math.max(post.likes, footerLikes);
      post.comments = Math.max(post.comments, footerComments);
    }
    post.comments = Math.max(post.comments, post.commentList.length);
    if (wall.length > 1) {
      post.skip = true;
      post.skipReason = `wall post by ${name} on ${wall[1]}'s timeline`;
    } else if (!post.text) {
      post.skip = true;
      post.skipReason = "no status text found";
    }
    posts.push(post);
  });
  return posts;
}

/** Compile scripts/ocr.swift once (much faster and more reliable than `swift script.swift` each time). */
function ocrBinary(): string {
  const src = path.join(ROOT, "scripts/ocr.swift");
  const bin = path.join(ROOT, "node_modules/.cache/status-guesser-ocr");
  if (!existsSync(bin) || statSync(bin).mtimeMs < statSync(src).mtimeMs) {
    console.log("Compiling OCR helper (first run only)…");
    mkdirSync(path.dirname(bin), { recursive: true });
    execFileSync("swiftc", ["-O", src, "-o", bin], { stdio: "inherit", timeout: 300_000 });
  }
  return bin;
}

function runOcr(files: string[]): OcrResult[] {
  if (files.length === 0) return [];
  const out = execFileSync(ocrBinary(), files, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
    timeout: 10 * 60_000, // fail loudly instead of hanging forever
  });
  return out.split("\n").filter(Boolean).map((l) => JSON.parse(l) as OcrResult);
}

function main(): void {
  const force = process.argv.includes("--force");
  const folders = readdirSync(DATA_DIR, { withFileTypes: true }).filter(
    (e) => e.isDirectory() && e.name.endsWith("_fbposts"),
  );

  for (const folder of folders) {
    const dir = path.join(DATA_DIR, folder.name);
    const postsPath = path.join(dir, "posts.json");
    const existing: PostsFile =
      !force && existsSync(postsPath) ? JSON.parse(readFileSync(postsPath, "utf8")) : { posts: [] };
    const done = new Set(existing.posts.map((p) => p.source));

    const images = readdirSync(dir)
      // avatar.jpg etc. is a profile photo, not a screenshot (same check as src/server/statuses.ts)
      .filter((f) => IMAGE_EXTS.has(path.extname(f).toLowerCase()) && !f.startsWith(".") && !/^avatar\.[a-z]+$/i.test(f))
      .filter((f) => !done.has(f))
      .sort();

    if (images.length === 0) {
      console.log(`${folder.name}: up to date (${existing.posts.length} posts)`);
      continue;
    }
    console.log(`${folder.name}: reading ${images.length} image(s)…`);
    const results = runOcr(images.map((f) => path.join(dir, f)));

    const added: Post[] = [];
    for (const r of results) {
      const parsed = parsePosts(r, path.basename(r.file));
      if (parsed.length === 0) {
        console.warn(`  ! ${path.basename(r.file)}: no post found (no text recognized)`);
      }
      added.push(...parsed);
    }
    const all = [...existing.posts, ...added].sort((a, b) => a.source.localeCompare(b.source));
    writeFileSync(postsPath, JSON.stringify({ posts: all }, null, 2) + "\n");

    for (const p of added) {
      const flag = p.skip ? `SKIP (${p.skipReason})` : `${p.likes}👍 ${p.comments}💬`;
      console.log(`  ${p.source} [${p.date}] ${flag}: ${p.text.slice(0, 70)}`);
    }
  }
}

main();
