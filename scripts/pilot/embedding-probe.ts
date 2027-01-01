/**
 * Prüfbefehl für den Embedding-Dienst (Ticket #692, W12-4): `bun run pilot:embedding-probe`.
 *
 * Bettet einen festen deutschen und einen festen englischen Satz ein und gibt Modell-ID, Dimension, Anzahl und Dauer aus,
 * nie Vektorwerte. Konfiguration über `BLOOMMD_EMBEDDING_*` (siehe `packages/core/src/embedding.ts`).
 *
 * Exit 0: beide Vektoren da, Dimension 1024. Exit 1: Dienst nicht erreichbar, Zeitlimit, falsche Dimension oder Anzahl,
 * HTTP-Fehler oder ungültige Antwort (Grund auf stderr). Exit 2: nicht konfiguriert („Embedding-Dienst nicht konfiguriert“)
 * oder ungültige Konfiguration. Der Lauf hängt nie: jede Anfrage hat das Zeitlimit des Adapters.
 */
import { EmbeddingError, embeddingProviderFromEnv, type EmbeddingFetch } from "../../packages/core/src/embedding";

export const PROBE_SAETZE = ["Die Katze schläft auf dem warmen Sofa.", "The cat is sleeping on the warm sofa."] as const;

export interface ProbeErgebnis {
  exit: 0 | 1 | 2;
  /** Zeilen für stdout (Erfolg). */
  ausgabe: string[];
  /** Grund auf stderr (Fehler). */
  fehler: string | null;
}

export async function probe(
  env: Readonly<Record<string, string | undefined>>,
  options: { fetch?: EmbeddingFetch; jetzt?: () => number } = {},
): Promise<ProbeErgebnis> {
  const jetzt = options.jetzt ?? (() => performance.now());
  let gebaut;
  try {
    gebaut = embeddingProviderFromEnv(env, options.fetch);
  } catch (error) {
    if (error instanceof EmbeddingError) return { exit: 2, ausgabe: [], fehler: `Ungültige Konfiguration: ${error.message}` };
    throw error;
  }
  if (!gebaut.ok) return { exit: 2, ausgabe: [], fehler: gebaut.reason };
  const { provider } = gebaut;
  const start = jetzt();
  try {
    const vektoren = await provider.embed(PROBE_SAETZE);
    const dauer = Math.round(jetzt() - start);
    return {
      exit: 0,
      ausgabe: [`Modell-ID: ${provider.modelId}`, `Dimension: ${vektoren[0]?.length ?? 0}`, `Anzahl: ${vektoren.length}`, `Dauer: ${dauer} ms`],
      fehler: null,
    };
  } catch (error) {
    if (error instanceof EmbeddingError) return { exit: 1, ausgabe: [], fehler: error.message };
    throw error;
  }
}

if (import.meta.main) {
  const ergebnis = await probe(process.env);
  if (ergebnis.ausgabe.length > 0) process.stdout.write(`${ergebnis.ausgabe.join("\n")}\n`);
  if (ergebnis.fehler) process.stderr.write(`${ergebnis.fehler}\n`);
  process.exitCode = ergebnis.exit;
}
