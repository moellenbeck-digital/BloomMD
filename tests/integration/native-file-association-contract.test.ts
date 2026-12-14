/**
 * Vertragstest zu Ticket #88 (docs/nachweise/t88.md): Die Zuordnungen, über die das System BloomMD
 * Dateien und Links übergibt, stehen in Konfigurationsdateien, die keine Kompilierung und kein
 * Plattform-Werkzeug brauchen. Dieser Test liest sie als Text und bricht, sobald eine Zuordnung
 * verschwindet — ohne macOS, iOS-Simulator oder Android-Emulator.
 *
 *   Desktop  packages/desktop/electrobun.config.ts   fileAssociations (md, markdown), urlSchemes
 *            packaging/arch/bloommd/bloommd.desktop  MimeType (Linux/Pacman)
 *   iOS      packages/mobile/ios/App/App/Info.plist  Markdown-Dokumenttyp, Öffnen am Ort, URL-Schema
 *   Android  packages/mobile/android/app/src/main/AndroidManifest.xml  Deep Links (keine Dateizuordnung)
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dir, "../..");
const read = (relative: string) => readFileSync(path.join(root, relative), "utf8");

// ---------------------------------------------------------------------------------------------
// Desktop (Electrobun)
// ---------------------------------------------------------------------------------------------

/** Stringliste hinter `key: [...]` im ersten passenden Eintrag; der Inhalt ist reines Literal. */
function stringList(source: string, key: string): string[] {
  const match = new RegExp(`${key}:\\s*\\[([^\\]]*)\\]`).exec(source);
  if (!match) return [];
  return [...match[1]!.matchAll(/"([^"]*)"|'([^']*)'/g)].map((entry) => entry[1] ?? entry[2] ?? "");
}

describe("@t88 Desktop: Dateizuordnung und URL-Schema", () => {
  const config = read("packages/desktop/electrobun.config.ts");

  test("fileAssociations enthält md und markdown als Editor", () => {
    const block = /fileAssociations:\s*\[([\s\S]*?)\]\s*,\s*\n/.exec(config)?.[0] ?? "";
    expect(block).not.toBe("");
    expect(stringList(block, "ext").sort()).toEqual(["markdown", "md"]);
    expect(block).toContain('role: "Editor"');
  });

  test("urlSchemes enthält bloommd", () => {
    expect(stringList(config, "urlSchemes")).toContain("bloommd");
  });

  test("Linux-Desktop-Datei meldet text/markdown und das bloommd-Schema", () => {
    const desktopFile = read("packaging/arch/bloommd/bloommd.desktop");
    const mimeTypes = /^MimeType=(.*)$/m.exec(desktopFile)?.[1]?.split(";").filter(Boolean) ?? [];
    expect(mimeTypes).toContain("text/markdown");
    expect(mimeTypes).toContain("x-scheme-handler/bloommd");
  });
});

// ---------------------------------------------------------------------------------------------
// iOS (Info.plist)
// ---------------------------------------------------------------------------------------------

type PlistValue = string | boolean | PlistValue[] | { [key: string]: PlistValue };

/** Minimaler XML-Plist-Leser für die Typen, die die Info.plist verwendet (dict, array, string, Bool). */
function parsePlist(xml: string): { [key: string]: PlistValue } {
  // Token: <key>/<string> mit Text, sonst ein Tag (auch schließend oder leer wie <true/>).
  const tokens = [...xml.replace(/<\?xml[\s\S]*?\?>|<!DOCTYPE[\s\S]*?>|<!--[\s\S]*?-->/g, "")
    .matchAll(/<(key|string)>([^<]*)<\/\1>|<(\/?)(dict|array|true|false)\/?>/g)]
    .map((match) => ({ name: match[1] ?? match[4]!, text: match[2] ?? "", closing: match[3] === "/" }));
  let index = 0;
  const unescape = (text: string) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const atClose = (name: string) => tokens[index]?.closing === true && tokens[index]?.name === name;

  function value(): PlistValue {
    const token = tokens[index++];
    if (!token) throw new Error("Info.plist: unerwartetes Ende");
    if (token.closing || token.name === "key") throw new Error(`Info.plist: unerwartetes ${token.closing ? "/" : ""}${token.name}`);
    if (token.name === "true") return true;
    if (token.name === "false") return false;
    if (token.name === "string") return unescape(token.text);
    if (token.name === "array") {
      const items: PlistValue[] = [];
      while (!atClose("array")) items.push(value());
      index += 1;
      return items;
    }
    const entries: { [key: string]: PlistValue } = {};
    while (!atClose("dict")) {
      const key = tokens[index++];
      if (!key || key.name !== "key" || key.closing) throw new Error("Info.plist: Schlüssel erwartet");
      entries[unescape(key.text)] = value();
    }
    index += 1;
    return entries;
  }

  const root = value();
  if (typeof root !== "object" || Array.isArray(root)) throw new Error("Info.plist: Wurzel ist kein dict");
  return root;
}

const asList = (entry: PlistValue | undefined): PlistValue[] => (Array.isArray(entry) ? entry : []);
const asDict = (entry: PlistValue | undefined): { [key: string]: PlistValue } =>
  entry !== null && typeof entry === "object" && !Array.isArray(entry) ? entry : {};

describe("@t88 iOS: Markdown-Dokumenttyp und Öffnen am Ort", () => {
  const plist = parsePlist(read("packages/mobile/ios/App/App/Info.plist"));
  const MARKDOWN_UTI = "net.daringfireball.markdown";

  test("CFBundleDocumentTypes deklariert Markdown als Editor", () => {
    const markdown = asList(plist.CFBundleDocumentTypes).map(asDict)
      .find((type) => asList(type.LSItemContentTypes).includes(MARKDOWN_UTI));
    expect(markdown).toBeDefined();
    expect(markdown!.CFBundleTypeRole).toBe("Editor");
  });

  test("UTImportedTypeDeclarations bindet md und markdown an den Markdown-Typ", () => {
    const declaration = asList(plist.UTImportedTypeDeclarations).map(asDict)
      .find((type) => type.UTTypeIdentifier === MARKDOWN_UTI);
    expect(declaration).toBeDefined();
    const extensions = asList(asDict(declaration!.UTTypeTagSpecification)["public.filename-extension"]);
    expect([...extensions].sort()).toEqual(["markdown", "md"]);
  });

  test("LSSupportsOpeningDocumentsInPlace ist an (Datei wird am Ort geöffnet, nicht kopiert)", () => {
    expect(plist.LSSupportsOpeningDocumentsInPlace).toBe(true);
  });

  test("CFBundleURLTypes registriert das Schema bloommd", () => {
    const schemes = asList(plist.CFBundleURLTypes).flatMap((type) => asList(asDict(type).CFBundleURLSchemes));
    expect(schemes).toContain("bloommd");
  });
});

// ---------------------------------------------------------------------------------------------
// Android (AndroidManifest.xml)
// ---------------------------------------------------------------------------------------------

interface IntentFilter {
  autoVerify: boolean;
  actions: string[];
  categories: string[];
  data: Record<string, string>[];
}

function intentFilters(manifest: string): IntentFilter[] {
  const attributes = (tag: string) => Object.fromEntries(
    [...tag.matchAll(/android:(\w+)="([^"]*)"/g)].map((attribute) => [attribute[1]!, attribute[2]!]),
  );
  return [...manifest.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<intent-filter([^>]*)>([\s\S]*?)<\/intent-filter>/g)].map((filter) => ({
    autoVerify: attributes(filter[1]!).autoVerify === "true",
    actions: [...filter[2]!.matchAll(/<action\s+([^>]*?)\/?>/g)].map((tag) => attributes(tag[1]!).name!),
    categories: [...filter[2]!.matchAll(/<category\s+([^>]*?)\/?>/g)].map((tag) => attributes(tag[1]!).name!),
    data: [...filter[2]!.matchAll(/<data\s+([^>]*?)\/?>/g)].map((tag) => attributes(tag[1]!)),
  }));
}

describe("@t88 Android: Deep-Link-Filter (keine Dateizuordnung)", () => {
  const filters = intentFilters(read("packages/mobile/android/app/src/main/AndroidManifest.xml"));
  const browsableViews = filters.filter((filter) => filter.actions.includes("android.intent.action.VIEW")
    && filter.categories.includes("android.intent.category.DEFAULT")
    && filter.categories.includes("android.intent.category.BROWSABLE"));

  test("Startfilter MAIN/LAUNCHER ist vorhanden", () => {
    expect(filters.some((filter) => filter.actions.includes("android.intent.action.MAIN")
      && filter.categories.includes("android.intent.category.LAUNCHER"))).toBe(true);
  });

  test("bloommd://open ist ein Deep Link der App", () => {
    expect(browsableViews.some((filter) => filter.data.some((data) => data.scheme === "bloommd" && data.host === "open"))).toBe(true);
  });

  test("https://bloommd.io/open ist ein verifizierter App Link", () => {
    const appLink = browsableViews.find((filter) => filter.data.some((data) =>
      data.scheme === "https" && data.host === "bloommd.io" && data.pathPrefix === "/open"));
    expect(appLink).toBeDefined();
    expect(appLink!.autoVerify).toBe(true);
  });
});
