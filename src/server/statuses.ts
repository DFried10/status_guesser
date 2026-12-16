import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

/**
 * Data layout (inside DATA_DIR):
 *
 *   <name>_fbposts/
 *     posts.json   -> generated from screenshots by `npm run extract` (hand-editable)
 *     *.txt        -> plain text statuses, one per non-empty line
 *     *.png/.jpg   -> source screenshots; NEVER served (they show the poster's name)
 *     avatar.jpg   -> optional profile photo (.jpg/.jpeg/.png/.gif/.webp), shown only after Reveal
 *
 * The friend's display name comes from the folder name: "sara_fbposts" -> "Sara".
 */

const FOLDER_SUFFIX = "_fbposts";
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic"]);
/** A profile photo, not a screenshot. Kept in sync with the same check in scripts/extract.ts. */
export const isAvatarFile = (name: string) => /^avatar\.[a-z]+$/i.test(name);
const AVATAR_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]); // what browsers can show

export type Comment = { name: string; text: string };

export type Status = {
  id: string;
  author: string; // friend's display name (from folder)
  name: string; // name as shown on Facebook, e.g. "Sara Fried"
  date: string;
  text: string;
  likes: number;
  comments: number;
  commentList: Comment[];
  avatar?: string; // URL of the author's photo, if their folder has one
};

/** What the browser gets before Reveal: no author, no real names anywhere (see toPublic). */
export type PublicStatus = Omit<Status, "author" | "name" | "commentList" | "avatar"> & {
  commentList: { name: string | null; text: string }[];
};

type ExtractedPost = Partial<Status> & { source: string; skip?: boolean };

const HIDDEN = "???";

function makeId(...parts: string[]): string {
  return createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, 16);
}

function displayName(folder: string): string {
  const raw = folder.slice(0, -FOLDER_SUFFIX.length).replace(/[_-]+/g, " ").trim();
  return raw.replace(/\b\w/g, (c) => c.toUpperCase());
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Builds a function that blanks out the given names (full and first) in text,
 * e.g. "hahha sara i love you" -> "hahha ??? i love you".
 */
export function makeRedactor(fullNames: string[]): (text: string) => string {
  const names = [...new Set(fullNames.flatMap((n) => [n, n.split(" ")[0]]))]
    .filter((n) => n.length >= 2)
    .sort((a, b) => b.length - a.length); // full name before first name
  if (names.length === 0) return (t) => t;
  const re = new RegExp(`\\b(?:${names.map(escapeRe).join("|")})\\b`, "gi");
  return (text) => text.replace(re, HIDDEN);
}

/** Every name a player could be recognised by: folder names plus names as shown on Facebook. */
export function friendNames(statuses: Status[]): string[] {
  return [...new Set(statuses.flatMap((s) => [s.author, s.name]))];
}

/**
 * The status as the browser sees it before Reveal:
 *  - no author field at all;
 *  - commenters become "Commenter 1", "Commenter 2"… (numbered per post so threads still read),
 *    and the author's own comments get name null (shown as "???");
 *  - the author's and every game friend's name is blanked out of the text.
 */
export function toPublic(s: Status, redact: (text: string) => string): PublicStatus {
  const isAuthor = (n: string) => n.toLowerCase() === s.name.toLowerCase();
  const labels = new Map<string, string>();
  for (const c of s.commentList) {
    const key = c.name.toLowerCase();
    if (!isAuthor(c.name) && !labels.has(key)) labels.set(key, `Commenter ${labels.size + 1}`);
  }
  return {
    id: s.id,
    date: s.date,
    text: redact(s.text),
    likes: s.likes,
    comments: s.comments,
    commentList: s.commentList.map((c) => ({
      name: isAuthor(c.name) ? null : labels.get(c.name.toLowerCase())!,
      text: redact(c.text),
    })),
  };
}

/** Split a text file into statuses: each non-empty line is one status (handles \n and \r\n). */
function parseTextFile(contents: string): string[] {
  return contents
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** avatars maps the id in an /api/avatar/<id> URL to the photo's file path. */
export type LoadResult = { statuses: Status[]; warnings: string[]; avatars: Map<string, string> };

export async function loadStatuses(dataDir: string): Promise<LoadResult> {
  const statuses: Status[] = [];
  const warnings: string[] = [];
  const avatars = new Map<string, string>();
  const entries = await readdir(dataDir, { withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.endsWith(FOLDER_SUFFIX)) continue;
    const folderPath = path.join(dataDir, entry.name);
    const author = displayName(entry.name);
    const files = await readdir(folderPath, { withFileTypes: true });
    const covered = new Set<string>();
    const firstStatus = statuses.length;

    // The URL uses a hash, not the name, so it doesn't say whose photo it is.
    let avatarUrl: string | undefined;
    const avatarFile = files.find((f) => f.isFile() && isAvatarFile(f.name));
    if (avatarFile && AVATAR_EXTS.has(path.extname(avatarFile.name).toLowerCase())) {
      const id = makeId(entry.name, avatarFile.name);
      avatars.set(id, path.join(folderPath, avatarFile.name));
      avatarUrl = `/api/avatar/${id}`;
    } else if (avatarFile) {
      warnings.push(`${entry.name}/${avatarFile.name}: browsers can't show this format; save it as avatar.jpg`);
    }

    const postsFile = files.find((f) => f.name === "posts.json");
    if (postsFile) {
      try {
        const { posts } = JSON.parse(await readFile(path.join(folderPath, "posts.json"), "utf8")) as {
          posts: ExtractedPost[];
        };
        posts.forEach((p, i) => {
          covered.add(p.source);
          if (p.skip || !p.text) return;
          statuses.push({
            id: makeId(entry.name, p.source, String(i), p.text),
            author,
            name: p.name || author,
            date: p.date ?? "",
            text: p.text,
            likes: p.likes ?? 0,
            comments: p.comments ?? 0,
            commentList: p.commentList ?? [],
          });
        });
      } catch (err) {
        warnings.push(`${entry.name}/posts.json is not valid JSON: ${(err as Error).message}`);
      }
    }

    for (const f of files) {
      if (!f.isFile() || f.name.startsWith(".") || isAvatarFile(f.name)) continue;
      const ext = path.extname(f.name).toLowerCase();
      if (IMAGE_EXTS.has(ext) && !covered.has(f.name)) {
        warnings.push(`${entry.name}/${f.name} has not been extracted yet (run: npm run extract)`);
      } else if (ext === ".txt") {
        const texts = parseTextFile(await readFile(path.join(folderPath, f.name), "utf8"));
        texts.forEach((text, i) => {
          statuses.push({
            id: makeId(entry.name, f.name, String(i), text),
            author,
            name: author,
            date: "",
            text,
            likes: 0,
            comments: 0,
            commentList: [],
          });
        });
      }
    }
    if (avatarUrl) for (const s of statuses.slice(firstStatus)) s.avatar = avatarUrl;
  }
  return { statuses, warnings, avatars };
}
