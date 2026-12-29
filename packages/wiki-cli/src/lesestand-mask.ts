/**
 * Removes what a card of a Lesestand (#1474) says about maps its identity may not read, in every spelling. Only the
 * Lesestand uses it: it knows the unfiltered list of the vault, so it can search for the real paths instead of link forms.
 */
import { relative } from "node:path/posix";
import { parseFrontmatter, stringifyFrontmatter } from "@bloommd/core/frontmatter";
import { extractLinks } from "@bloommd/core";
import { HIDDEN_LINK_TEXT, linkCandidatePaths, maskHiddenLinks } from "./agent-context";

/** Inside YAML and JSON values no brackets: `[…]` would be a list in YAML. */
const HIDDEN_VALUE = "ausgeblendet";
const HEADER_RE = /^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;
const META_RE = /(<!--\s*bloommd:meta=)(\{.*\})(\s*-->)/g;
const WIKILINK_RE = /!?\[\[([^\]\n]+)\]\]/g;
const ACCENTS: Record<string, string> = { uml: "\u0308", acute: "\u0301", grave: "\u0300", circ: "\u0302", tilde: "\u0303", ring: "\u030a", cedil: "\u0327" };
const ENTITIES: Record<string, string> = { amp: "&", sol: "/", bsol: "\\", period: ".", lowbar: "_", hyphen: "-", num: "#", nbsp: " ", lpar: "(", rpar: ")", apos: "'", quot: "\"", szlig: "ß" };

const fold = (text: string) => text.normalize("NFD").toUpperCase().toLowerCase().normalize("NFD");
const stem = (path: string) => path.replace(/\.md$/i, "");
const baseName = (path: string) => stem(path.slice(path.lastIndexOf("/") + 1));

/** The character written at `at` and how many characters of the text it takes: %XX, HTML entity or `\` escape. */
function decodeAt(text: string, at: number): [string, number] {
  const rest = text.slice(at, at + 24);
  const percent = /^(?:%[0-9a-f]{2}){1,4}/i.exec(rest)?.[0];
  if (percent) {
    for (let length = 3; length <= percent.length; length += 3) {
      try {
        return [decodeURIComponent(percent.slice(0, length)), length];
      } catch {
        // More bytes belong to this character, or it is not one.
      }
    }
  }
  const entity = /^&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z])(uml|acute|grave|circ|tilde|ring|cedil)|([a-z]+));/i.exec(rest);
  if (entity) {
    const [all, decimal, hex, letter, accent, name] = entity;
    const code = decimal ? Number(decimal) : hex ? parseInt(hex, 16) : undefined;
    const char = code !== undefined ? (code <= 0x10ffff ? String.fromCodePoint(code) : undefined) : letter ? letter + ACCENTS[accent!.toLowerCase()] : ENTITIES[name!];
    if (char !== undefined) return [char, all.length];
  }
  if (rest.startsWith("\\")) {
    const unicode = /^\\(?:u([0-9a-f]{4})|x([0-9a-f]{2}))/i.exec(rest);
    if (unicode) return [String.fromCharCode(parseInt(unicode[1] ?? unicode[2]!, 16)), unicode[0].length];
    // Before punctuation it only escapes (`\_`, `\/`); elsewhere it separates folders as in a Windows path.
    return /^\\[!-\/:-@[-`{-~]/.test(rest) ? [rest[1]!, 2] : ["/", 1];
  }
  if (rest.startsWith("''")) return ["'", 2];
  const char = String.fromCodePoint(text.codePointAt(at)!);
  return [char, char.length];
}

interface View {
  text: string;
  /** For every unit of `text` where its source begins and ends. */
  from: number[];
  to: number[];
}

/** The text as it is read: folded (case, Unicode form), whitespace runs as one space, optionally decoded. */
function view(source: string, decode: boolean): View {
  const out: View = { text: "", from: [], to: [] };
  for (let at = 0; at < source.length;) {
    const plain = String.fromCodePoint(source.codePointAt(at)!);
    const [char, length] = decode ? decodeAt(source, at) : [plain, plain.length];
    const space = /^\s+$/.test(char);
    if (space && out.text.endsWith(" ")) out.to[out.to.length - 1] = at + length;
    else {
      for (const unit of (space ? " " : fold(char)).split("")) {
        out.text += unit;
        out.from.push(at);
        out.to.push(at + length);
      }
    }
    at += length;
  }
  return out;
}

interface Pattern {
  text: string;
  /** A name without folder is free text unless `.md` follows. */
  needsMd: boolean;
}

const pattern = (path: string, spelled: string): Pattern => ({ text: view(stem(spelled), false).text, needsMd: !path.includes("/") });

/** How a text can name these maps: the path, and as written from the folder of the card (also with `../`). Full paths are folded once. */
function patterns(paths: readonly string[]): (fromPath: string) => Pattern[] {
  const full = paths.map((path) => pattern(path, path));
  const folders = new Map<string, Pattern[]>();
  return (fromPath) => {
    const folder = fromPath.slice(0, fromPath.lastIndexOf("/") + 1);
    if (!folder) return full;
    let found = folders.get(folder);
    if (!found) {
      found = full.concat(paths.map((path) => {
        const near = relative(folder, path);
        return pattern(near, near);
      }));
      folders.set(folder, found);
    }
    return found;
  };
}

const WORD = /[\p{L}\p{N}\p{M}]/u;

/** Where the patterns stand in the view, as ranges of the source; `.md` belongs to them. */
function occurrences({ text, from, to }: View, wanted: readonly Pattern[]): Array<[number, number]> {
  const found: Array<[number, number]> = [];
  for (const pattern of wanted) {
    for (let at = text.indexOf(pattern.text); at !== -1; at = text.indexOf(pattern.text, at + 1)) {
      let end = at + pattern.text.length;
      const md = text.startsWith(".md", end) && !WORD.test(text[end + 3] ?? "");
      if (md) end += 3;
      if ((pattern.needsMd && !md) || (at > 0 && WORD.test(text[at - 1]!)) || WORD.test(text[end] ?? "")) continue;
      found.push([from[at]!, to[end - 1]!]);
    }
  }
  return found;
}

export interface HiddenAccess {
  canRead: (path: string) => boolean;
  /** Every map of the vault, readable or not. */
  all: readonly string[];
}

/** A function that rewrites one card. Maps the identity may read, and references to them, stay as written. */
export function hiddenMasker({ canRead, all }: HiddenAccess): (markdown: string, fromPath: string) => string {
  const visible = all.filter(canRead);
  const hidden = all.filter((path) => !canRead(path));
  const visibleSet = new Set(visible);
  const known = new Set(visible.map((path) => fold(path)));
  const nameOf = (path: string) => fold(baseName(path));
  const visibleNames = new Set(visible.map(nameOf));
  const hiddenNames = new Set(hidden.map(nameOf).filter((name) => !visibleNames.has(name)));
  const readName = (target: string) => view(stem(target.trim()), true).text;
  const isHiddenName = (target: string) => !/[\/\\]/.test(target) && hiddenNames.has(readName(target));

  const hiddenKnown = new Set(hidden.map((path) => fold(path)));

  /**
   * Is this value of a reference field one that must not be shown? `named` = a bare word can name a map.
   * `freeText` = the field also takes prose: only a wiki link, `.md` or the path of an existing hidden map is a reference.
   */
  const hiddenValue = (value: string, fromPath: string, named: boolean, freeText = false): boolean => {
    let text = value.trim();
    const wiki = /^!?\[\[([^\]]*)\]\]$/.exec(text);
    if (wiki) text = wiki[1]!.split(/\\?\|/)[0]!.trim();
    if (/^[a-z][a-z0-9+.-]+:/i.test(text)) return false;
    const [path = "", anchor] = text.split("#", 2);
    if (!path) return false;
    const pathLike = Boolean(wiki) || anchor !== undefined || /[\/\\]|\.md$/i.test(path);
    if (!/[\/\\]/.test(path)) {
      if ((named || pathLike) && visibleNames.has(readName(path))) return false;
      if ((named || pathLike) && hiddenNames.has(readName(path))) return true;
    }
    if (!pathLike) return false;
    const candidates = linkCandidatePaths(path.replace(/\\/g, "/"), fromPath);
    if (freeText && !wiki && !/\.md$/i.test(path)) return /[\/\\]/.test(path) && candidates.some((candidate) => hiddenKnown.has(fold(candidate)));
    return candidates.some((candidate) => !canRead(candidate)) && !candidates.some((candidate) => known.has(fold(candidate)));
  };

  /** `bloommd:meta`: the fields that point at a map. */
  const maskMeta = (text: string, fromPath: string) => text.replace(META_RE, (comment, open: string, json: string, close: string) => {
    let meta: Record<string, unknown>;
    try {
      meta = JSON.parse(json);
    } catch {
      return comment;
    }
    let changed = false;
    const check = (value: unknown, named: boolean, freeText = false) => {
      if (typeof value !== "string" || !hiddenValue(value, fromPath, named, freeText)) return value;
      changed = true;
      return HIDDEN_VALUE;
    };
    if (Array.isArray(meta.relations)) meta.relations = meta.relations.map((entry: unknown) => (entry && typeof entry === "object" ? { ...entry, target: check((entry as Record<string, unknown>).target, false) } : check(entry, false)));
    for (const field of ["note", "blockedBy", "targetNodeId"]) if (field in meta) meta[field] = check(meta[field], field === "note", field !== "note");
    return changed ? `${open}${JSON.stringify(meta).replace(/-->/g, "--\\u003e")}${close}` : comment;
  });

  /** The reference fields of the header; it is written anew only when one of them changes. */
  const maskFields = (header: string, fromPath: string): string => {
    const { data } = parseFrontmatter(header);
    let changed = false;
    const check = (value: unknown, named: boolean, freeText: boolean): unknown => {
      if (Array.isArray(value)) return value.map((entry) => check(entry, named, freeText));
      if (value && typeof value === "object") return { ...value, ...("target" in value ? { target: check((value as Record<string, unknown>).target, named, freeText) } : {}) };
      if (typeof value !== "string" || !hiddenValue(value, fromPath, named, freeText)) return value;
      changed = true;
      return HIDDEN_VALUE;
    };
    for (const [field, named] of [["relations", false], ["replaced_by", true], ["source", false]] as const) if (field in data) data[field] = check(data[field], named, field === "source");
    return changed ? stringifyFrontmatter("", data) : header;
  };

  const hiddenPatterns = patterns(hidden);
  const visiblePatterns = patterns(visible);

  /** Every place where a hidden map is still written, replaced by `token`. */
  const scrub = (text: string, fromPath: string, token: string): string => {
    const wanted = hiddenPatterns(fromPath);
    const kept = visiblePatterns(fromPath);
    const ranges: Array<[number, number]> = [];
    for (const decode of [true, false]) {
      const read = view(text, decode);
      const found = occurrences(read, wanted);
      if (found.length === 0) continue;
      const allowed = occurrences(read, kept);
      ranges.push(...found.filter(([start, end]) => !allowed.some(([first, last]) => first <= start && end <= last)));
    }
    ranges.sort((a, b) => a[0] - b[0]);
    let out = "";
    let done = 0;
    for (const [start, end] of ranges) {
      if (end <= done) continue;
      // The heading or node after `#` belongs to the hidden map too.
      const stop = end + (/^(?:#|%23)[^\s)\]"'<>,}|]*/i.exec(text.slice(end))?.[0].length ?? 0);
      out += start < done ? "" : `${text.slice(done, start)}${token}`;
      done = stop;
    }
    return out + text.slice(done);
  };

  /** Wiki and Markdown links that name a hidden map without a folder. */
  const maskNames = (text: string, token: string) => {
    let out = text.replace(WIKILINK_RE, (link, inner: string) => (isHiddenName(inner.split(/\\?\|/)[0]!.split("#")[0]!) ? token : link));
    for (const link of extractLinks(out)) if (!link.pdf && isHiddenName(link.target)) out = out.split(link.raw).join(token);
    return out;
  };

  const links = (text: string, fromPath: string) => maskHiddenLinks(text, fromPath, { canRead, visible: visibleSet });

  return (markdown, fromPath) => {
    let header = HEADER_RE.exec(markdown)?.[0] ?? "";
    let body = markdown.slice(header.length);
    if (header) {
      header = maskFields(header, fromPath);
      header = links(header, fromPath).split(HIDDEN_LINK_TEXT).join(HIDDEN_VALUE);
      header = scrub(maskNames(header, HIDDEN_VALUE), fromPath, HIDDEN_VALUE);
    }
    body = scrub(maskNames(links(maskMeta(body, fromPath), fromPath), HIDDEN_LINK_TEXT), fromPath, HIDDEN_LINK_TEXT);
    return header + body;
  };
}
