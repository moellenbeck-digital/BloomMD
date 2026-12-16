/** Vergleicht die Läufe aus messen.sh: bun scripts/spike-861/auswerten.ts */
import { existsSync, readFileSync } from "node:fs";

const DIR = `${import.meta.dir}/.ergebnis`;
const FILES = ["first-sync-edits", "unconfirmed-edits", "eigene"];
const RUNS = [1, 2, 3];
type Case = { pass: number; runs: number; moved: boolean; reasons: Set<string> };

function read(art: string): Map<string, Case> {
  const cases = new Map<string, Case>();
  for (const file of FILES) for (const run of RUNS) {
    const xml = `${DIR}/${art}/${file}-${run}.xml`;
    if (!existsSync(xml)) throw new Error(`fehlt: ${xml}`);
    // Log order: markers of a test come before its (pass)/(fail) line.
    const marks = new Map<string, string[]>();
    let open: string[] = [];
    for (const line of readFileSync(`${DIR}/${art}/${file}-${run}.log`, "utf8").split("\n")) {
      if (line.startsWith("[861] ")) open.push(line.slice(6));
      const done = /^\((?:pass|fail)\) (.*?)(?: \[[\d.]+m?s\])?$/.exec(line);
      // bun repeats failed cases in a summary: only the first line carries the markers.
      if (done) { if (!marks.has(done[1]!)) marks.set(done[1]!, open); open = []; }
    }
    for (const [, attrs, body] of readFileSync(xml, "utf8").matchAll(/<testcase ([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
      const attr = (name: string) => (new RegExp(`\\b${name}="([^"]*)"`).exec(attrs!)?.[1] ?? "")
        .replaceAll("&apos;", "'").replaceAll("&quot;", '"').replaceAll("&gt;", ">").replaceAll("&lt;", "<").replaceAll("&amp;", "&");
      const name = attr("name");
      const key = `${file} :: ${attr("classname")} :: ${name}`;
      const entry = cases.get(key) ?? { pass: 0, runs: 0, moved: false, reasons: new Set<string>() };
      entry.runs += 1;
      if (!/<(failure|error)\b/.test(body ?? "")) entry.pass += 1;
      for (const [title, list] of marks) if (title === name || title.endsWith(`> ${name}`) && title.includes(attr("classname").split(" &gt; ")[0]!)) {
        if (list.includes("verschoben")) entry.moved = true;
        for (const mark of list) if (mark.startsWith("frei durch ")) entry.reasons.add(mark.slice(11));
      }
      cases.set(key, entry);
    }
  }
  return cases;
}

const main = read("main");
const proto = read("prototyp");
const control = existsSync(`${DIR}/kontrolle/eigene-3.xml`) ? read("kontrolle") : null;
for (const [group, files] of [["97 Fälle aus PR #1073", ["first-sync-edits", "unconfirmed-edits"]], ["eigene Fälle", ["eigene"]]] as const) {
  const buckets: Record<string, string[]> = { behoben: [], schlechter: [], "offen (rot)": [], "schon vorher grün": [], flatterig: [] };
  let total = 0, moved = 0, fixedByMove = 0;
  for (const [key, a] of main) {
    if (!files.some((file) => key.startsWith(`${file} ::`))) continue;
    const b = proto.get(key);
    if (!b) throw new Error(`fehlt im Prototyp: ${key}`);
    total += 1;
    if (b.moved) moved += 1;
    const bucket = b.pass < a.pass ? "schlechter"
      : (a.pass > 0 && a.pass < a.runs) || (b.pass > 0 && b.pass < b.runs) ? "flatterig"
      : a.pass === a.runs ? "schon vorher grün" : b.pass === b.runs ? "behoben" : "offen (rot)";
    if (bucket === "behoben" && b.moved) fixedByMove += 1;
    buckets[bucket]!.push(`main ${a.pass}/${a.runs} · prototyp ${b.pass}/${b.runs}${control ? ` · kontrolle ${control.get(key)?.pass}/3` : ""}${b.moved ? ` · verschoben (${[...b.reasons].join(",")})` : ""} · ${key}`);
  }
  const sum = (cases: Map<string, Case>) => [...cases].filter(([key]) => files.some((file) => key.startsWith(`${file} ::`))).filter(([, c]) => c.pass === c.runs).length;
  console.log(`\n## ${group}: ${total} Fälle`);
  console.log(`3/3 grün: main ${sum(main)}, prototyp ${sum(proto)}${control ? `, kontrolle ${sum(control)}` : ""}`);
  console.log(`Eingabe verschoben: ${moved} Fälle; davon behoben: ${fixedByMove} von ${buckets.behoben!.length} behobenen`);
  for (const [name, list] of Object.entries(buckets)) console.log(`${name}: ${list.length}`);
  for (const [name, list] of Object.entries(buckets)) if (list.length) console.log(`\n### ${name}\n${list.sort().join("\n")}`);
}
