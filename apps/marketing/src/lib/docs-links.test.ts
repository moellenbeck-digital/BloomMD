import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { parseDocPage } from "./docs";

/**
 * Dead documentation links anywhere in the repository (#949): references to the help pages
 * (`/docs…`, `https://bloommd.io/docs…`) from the website, its content, the apps, the README files,
 * `docs/` and the store texts, plus relative links between Markdown files. Everything is checked
 * against the files of the repository, so the test needs no network. External addresses are
 * therefore not checked. The links between the help pages themselves are also covered, in more
 * detail, by `docs-content.test.ts`.
 *
 * A draft help page answers 404. Only draft content may link to one (both go live together).
 */

const REPO = join(import.meta.dir, "..", "..", "..", "..");
const MARKETING = join(REPO, "apps", "marketing");
const DOCS_DIR = join(MARKETING, "content", "docs");
const PUBLIC_DIR = join(MARKETING, "public");

const SKIPPED_DIRS = new Set(["node_modules", ".next", "dist", "build", "Pods", "e2e"]);
const SOURCE = /\.(tsx?|mjs)$/;
const TEXT = /\.(md|txt)$/;

function walk(path: string, matches: RegExp): string[] {
  if (!existsSync(path)) return [];
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return SKIPPED_DIRS.has(entry.name) ? [] : walk(join(path, entry.name), matches);
    return entry.isFile() && matches.test(entry.name) ? [join(path, entry.name)] : [];
  });
}

function children(dir: string): string[] {
  return readdirSync(join(REPO, dir), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => join(dir, entry.name));
}

const packages = [...children("apps"), ...children("packages"), ...children("plugins")];

/** Markdown whose relative links have to point to a file of the repository. */
const markdownFiles = [
  ...["README.md", "CONTRIBUTING.md", "SECURITY.md", "AGENTS.md"].map((file) => join(REPO, file)),
  ...walk(join(REPO, "docs"), /\.md$/),
  ...walk(join(REPO, "packages", "mobile", "store"), /\.md$/),
  ...packages.map((dir) => join(REPO, dir, "README.md")).filter((file) => existsSync(file)),
];

/** Everything that may name a help page. The changelog is history and not checked. */
const referencingFiles = [...new Set([
  ...markdownFiles,
  ...walk(join(MARKETING, "content"), TEXT),
  ...walk(join(PUBLIC_DIR, "llms.txt"), TEXT),
  ...walk(join(MARKETING, "next.config.mjs"), SOURCE),
  ...walk(join(REPO, "apps", "app", "content"), TEXT),
  ...walk(join(REPO, "packages", "mobile", "store"), TEXT),
  ...packages.flatMap((dir) => walk(join(REPO, dir, "src"), SOURCE)),
])].filter((file) => !/\.test\.tsx?$/.test(file));

const published = new Set(walk(DOCS_DIR, /\.md$/).flatMap((file) => {
  const name = relative(DOCS_DIR, file);
  const page = parseDocPage(name, readFileSync(file, "utf8"));
  return page ? [name.endsWith("-en.md") ? `${page.slug}?lang=en` : page.slug] : [];
}));

/**
 * A reference to `/docs` on the website: a Markdown link, a quoted path, a path appended to a
 * base-address variable, or the public address. A template expression ends the path, so
 * `/docs/${slug}` is checked as `/docs`.
 */
const DOC_REFERENCE = /(?:\]\(|["'`]|\$\{[\w.()]+\}|bloommd\.(?:io|app))(\/(?:en\/)?docs(?![\w.-])(?:\/[^\s)("'`<>\]\\?#$|]*)?)(\?[^\s)"'`<>\\#$|]*)?/g;

function docReferences(text: string): { path: string; english: boolean }[] {
  return [...text.matchAll(DOC_REFERENCE)].map((match) => ({
    path: (match[1] ?? "").replace(/[.,;:*]+$/, "").replace(/\/$/, ""),
    english: /[?&]lang=en(?![\w-])/.test(match[2] ?? ""),
  }));
}

/** The dead references of a text, as written. `draftsAllowed` is for content that is itself a draft. */
function deadDocReferences(text: string, draftsAllowed = false): string[] {
  return docReferences(text).flatMap(({ path, english }) => {
    const shown = english ? `${path}?lang=en` : path;
    // `/docs/name.png` and the like are files under public/, not help pages.
    if (/\.[a-z0-9]+$/i.test(path)) return existsSync(join(PUBLIC_DIR, path)) ? [] : [shown];
    if (path.startsWith("/en/")) return [shown];
    const slug = path.replace(/^\/docs\/?/, "");
    const file = `${slug || "index"}${english ? "-en" : ""}.md`;
    const page = english ? `${slug}?lang=en` : slug;
    const alive = published.has(page) || (draftsAllowed && !slug.includes("/") && existsSync(join(DOCS_DIR, file)));
    return alive ? [] : [shown];
  });
}

/** Local link targets of a Markdown text that do not exist: relative files and files on `main` of this repository. */
function deadFileLinks(markdown: string, from: string): string[] {
  const text = markdown.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
  return [...text.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\)|<(?:a|img|source)\b[^>]*?\s(?:href|src|srcset)="([^"]+)"/g)].flatMap((match) => {
    const target = match[1] ?? match[2] ?? "";
    const onMain = /^https:\/\/github\.com\/moellenbeck-digital\/BloomMD\/(?:blob|tree)\/main\/([^?#]*)/.exec(target)?.[1];
    // Site paths (`/download`) belong to the website, other addresses need the network.
    if (onMain === undefined && /^([a-z][a-z0-9+.-]*:|#|\/)/i.test(target)) return [];
    const path = decodeURIComponent(onMain ?? target.split(/[?#]/)[0] ?? "");
    return existsSync(resolve(onMain === undefined ? dirname(from) : REPO, path)) ? [] : [target];
  });
}

/** News, posts and help pages with `draft: true` are not served. */
function isDraft(file: string, text: string): boolean {
  return file.startsWith(join(MARKETING, "content")) && /^---\n(?:(?!---\n)[^\n]*\n)*?draft:\s*["']?true/.test(text);
}

describe("documentation links (#949)", () => {
  test("the check covers website, content, apps, README, docs and store texts", () => {
    const paths = referencingFiles.map((file) => relative(REPO, file));
    for (const path of [
      "README.md",
      "docs/PILOT-NUTZEN.md",
      "apps/marketing/content/docs/index.md",
      "apps/marketing/content/news/web-release-050.md",
      "apps/marketing/src/app/page.tsx",
      "apps/marketing/src/app/docs/layout.tsx",
      "apps/marketing/public/llms.txt",
      "apps/app/src/app/app/page.tsx",
      "packages/ui/src/components/AboutDialog.tsx",
      "packages/mobile/store/ios/metadata/de-DE/support_url.txt",
    ]) {
      expect(paths).toContain(path);
    }
    const references = referencingFiles.reduce((count, file) => count + docReferences(readFileSync(file, "utf8")).length, 0);
    expect(references).toBeGreaterThan(100);
  });

  test("every reference to a help page leads to a published page or a file", () => {
    const dead = referencingFiles.flatMap((file) => {
      const text = readFileSync(file, "utf8");
      return deadDocReferences(text, isDraft(file, text)).map((target) => `${relative(REPO, file)}: ${target}`);
    });
    expect(dead).toEqual([]);
  });

  test("every relative link in README files and docs/ points to an existing file", () => {
    const dead = [...markdownFiles, ...walk(join(MARKETING, "content"), /\.md$/), join(MARKETING, "src", "app", "roadmap", "roadmap-page.tsx")].flatMap((file) => {
      const text = readFileSync(file, "utf8");
      // Site content links with site paths; only its links to files on GitHub are file links.
      return deadFileLinks(text, file).map((target) => `${relative(REPO, file)}: ${target}`);
    });
    expect(dead).toEqual([]);
  });

  test("German and English of a help page are published together, so a language switch never ends in 404", () => {
    const german = [...published].filter((page) => !page.endsWith("?lang=en")).sort();
    const english = [...published].filter((page) => page.endsWith("?lang=en")).map((page) => page.replace("?lang=en", "")).sort();
    expect(english).toEqual(german);
  });

  // Counter-check: built-in dead links have to be reported, in every form a reference takes.
  test("the check reports dead links", () => {
    expect(deadDocReferences([
      "[a](/docs/gibt-es-nicht) [b](/docs/web?lang=en#x) [c](/docs) [d](/docs/gibt-es-nicht.png)",
      'href="/docs/ipad" `${marketing}/docs/nirgends${en ? "?lang=en" : ""}`',
      "https://bloommd.io/docs/ipad?lang=en und https://bloommd.io/docs/desktop.",
      'href="/en/docs" `/docs/${slug}`',
    ].join("\n"))).toEqual([
      "/docs/gibt-es-nicht",
      "/docs/gibt-es-nicht.png",
      "/docs/ipad",
      "/docs/nirgends",
      "/docs/ipad?lang=en",
      "/en/docs",
    ]);
    expect(deadDocReferences("[a](/docs/ipad)", true)).toEqual([]);
    expect(deadDocReferences("[a](/docs/gibt-es-nicht)", true)).toEqual(["/docs/gibt-es-nicht"]);
    expect(deadFileLinks(
      "[a](docs/ARCHITECTURE.md#x) [b](docs/FEHLT.md) [c](https://github.com/moellenbeck-digital/BloomMD/blob/main/LICENSE) "
        + "[d](https://github.com/moellenbeck-digital/BloomMD/blob/main/FEHLT) [e](/download) [f](#x) `[g](fehlt.md)`",
      join(REPO, "README.md"),
    )).toEqual(["docs/FEHLT.md", "https://github.com/moellenbeck-digital/BloomMD/blob/main/FEHLT"]);
  });
});
