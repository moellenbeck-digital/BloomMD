import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";

/**
 * Ticket #533 — gemeinsame Pfade für Spec und Config des E2E-Laufs „Quellenpflicht für Wiki-Vorschläge“.
 *
 * Wiki-Ordner (`BLOOMMD_WIKI_DIR`) und Vorschlags-Ordner (`BLOOMMD_WIKI_PROPOSALS_DIR`) der App liegen in einem eigenen
 * Temp-Ordner, den nur dieser Lauf benutzt. `prepareT533()` ist idempotent: Die Config ruft es beim Laden auf
 * (Ordner müssen vor dem Server existieren), die Spec setzt damit vor jedem Fall zurück.
 */
export const T533_ROOT = process.env.BLOOMMD_T533_DIR ?? path.join(tmpdir(), "bloommd-e2e-t533");
export const T533_WIKI_DIR = path.join(T533_ROOT, "wiki");
export const T533_PROPOSALS_DIR = path.join(T533_ROOT, "proposals");

/** Legt Wiki-Bundle (per `bloommd-wiki init`) und leeren Vorschlags-Ordner an; entfernt alle Vorschläge und die Seiten der Fälle. */
export function prepareT533(): void {
  mkdirSync(T533_PROPOSALS_DIR, { recursive: true });
  if (!existsSync(path.join(T533_WIKI_DIR, "index.md"))) {
    const init = spawnSync("bun", [WIKI_CLI, "init", T533_WIKI_DIR, "T533"], { encoding: "utf8", timeout: 60_000 });
    if (init.status !== 0) throw new Error(`bloommd-wiki init failed: ${init.stdout}${init.stderr}`);
  }
  for (const name of readdirSync(T533_PROPOSALS_DIR)) rmSync(path.join(T533_PROPOSALS_DIR, name), { force: true });
  for (const page of ["bare.md", "sourced.md"]) rmSync(path.join(T533_WIKI_DIR, "concepts", page), { force: true });
}

/** Räumt den gesamten Temp-Ordner des Laufs weg. */
export function removeT533(): void {
  rmSync(T533_ROOT, { recursive: true, force: true });
}
