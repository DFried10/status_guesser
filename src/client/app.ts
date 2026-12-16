type PostComment = { name: string | null; text: string };
type Post = {
  id: string;
  date: string;
  text: string;
  likes: number;
  comments: number;
  commentList: PostComment[];
};
type RevealedPost = Post & {
  author: string;
  name: string;
  avatar?: string;
  commentList: { name: string; text: string }[];
};

const HIDDEN = "???";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const card = $<HTMLElement>("card");
const answer = $<HTMLDivElement>("answer");
const revealBtn = $<HTMLButtonElement>("reveal");
const nextBtn = $<HTMLButtonElement>("next");
const counter = $<HTMLSpanElement>("counter");
const friendsEl = $<HTMLParagraphElement>("friends");

let all: Post[] = [];
let deck: Post[] = [];
let current: Post | null = null;
let revealed = false;

function shuffle<T>(items: T[]): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Text with every "???" shown as a highlighted blank. */
function richText(text: string, className: string): HTMLElement {
  const p = el("p", className);
  text.split(HIDDEN).forEach((part, i) => {
    if (i > 0) p.append(el("span", "blank", HIDDEN));
    p.append(part);
  });
  return p;
}

const COLORS = ["#e9711c", "#1b74e4", "#42b72a", "#9360f7", "#f02849", "#00a400", "#e4a11b", "#0a7b83"];
function avatar(name: string | null, size: "lg" | "sm", mystery: boolean, photo?: string): HTMLElement {
  const a = el("div", `avatar ${size}`);
  if (!name || mystery) {
    a.classList.add("mystery");
    a.textContent = name?.match(/\d+$/)?.[0] ?? "?"; // "Commenter 2" -> "2"
    return a;
  }
  if (photo) {
    const img = el("img");
    img.src = photo;
    img.alt = name;
    a.append(img);
    return a;
  }
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  a.style.background = COLORS[h % COLORS.length];
  a.textContent = name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
  return a;
}

function renderPost(post: Post | RevealedPost, who: string | null): void {
  card.replaceChildren();
  const photo = "avatar" in post ? post.avatar : undefined;

  const header = el("div", "post-header");
  const meta = el("div", "meta");
  meta.append(el("div", who ? "name" : "name hidden", who ?? "Who posted this?"));
  if (post.date) meta.append(el("div", "date", `${post.date} · 👥`));
  header.append(avatar(who, "lg", false, photo), meta, el("div", "dots", "•••"));

  const body = richText(post.text, "post-text");

  const bar = el("div", "action-bar");
  bar.append(el("span", "", `👍 ${post.likes || ""}`), el("span", "", `💬 ${post.comments || ""}`), el("span", "", "↪"));

  card.append(header, body, bar);

  if (post.commentList.length) {
    const list = el("div", "comments");
    for (const c of post.commentList) {
      const row = el("div", "comment");
      const bubble = el("div", "bubble");
      // Before Reveal, names are placeholders ("Commenter 1") or null for the author.
      const anon = who === null;
      bubble.append(el("div", anon ? "c-name hidden" : "c-name", c.name ?? HIDDEN), richText(c.text, "c-text"));
      const own = who !== null && c.name?.toLowerCase() === who.toLowerCase(); // the author replying
      row.append(avatar(c.name, "sm", anon, own ? photo : undefined), bubble);
      list.append(row);
    }
    card.append(list);
  }
}

function show(post: Post): void {
  current = post;
  revealed = false;
  answer.textContent = "";
  answer.classList.remove("shown");
  revealBtn.disabled = false;
  renderPost(post, null);
  counter.textContent = `${all.length - deck.length} of ${all.length}`;
}

function next(): void {
  if (deck.length === 0) deck = shuffle(all); // every status once before any repeats
  const post = deck.pop();
  if (post) show(post);
  window.scrollTo({ top: 0, behavior: "smooth" });
}

async function reveal(): Promise<void> {
  if (!current || revealed) return;
  revealed = true;
  revealBtn.disabled = true;
  const res = await fetch(`/api/reveal/${current.id}`);
  if (!res.ok) {
    answer.textContent = "Couldn't find who posted this 🤷";
  } else {
    const full = (await res.json()) as RevealedPost;
    renderPost(full, full.name);
    answer.textContent = `It was ${full.author}!`;
  }
  answer.classList.add("shown");
}

async function init(): Promise<void> {
  const res = await fetch("/api/statuses");
  const data = (await res.json()) as { statuses: Post[]; friends: string[] };
  all = data.statuses;
  friendsEl.textContent = `Suspects: ${data.friends.join(", ")}`;
  if (all.length === 0) {
    card.textContent = "No statuses found. Add some *_fbposts folders and run npm run extract.";
    revealBtn.disabled = nextBtn.disabled = true;
    return;
  }
  next();
}

revealBtn.addEventListener("click", reveal);
nextBtn.addEventListener("click", next);
document.addEventListener("keydown", (e) => {
  if (e.key === " " || e.key === "Enter") {
    e.preventDefault();
    revealed ? next() : reveal();
  } else if (e.key === "ArrowRight") {
    next();
  }
});

init().catch((err) => {
  console.error(err);
  card.textContent = "Something went wrong loading statuses.";
});
