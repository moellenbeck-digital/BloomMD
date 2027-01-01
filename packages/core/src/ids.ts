/**
 * UUID v4 für Browser und Server. `crypto.randomUUID` gibt es im Browser nur in sicheren Kontexten
 * (https, localhost); über http fehlt sie. Dann fällt der Helfer auf `crypto.getRandomValues` zurück,
 * das überall verfügbar ist. Das Ergebnis hat in beiden Fällen dasselbe Format.
 */
export function randomUuid(): string {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi.randomUUID === "function") return cryptoApi.randomUUID();
  const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Kurze Knoten-ID (8 Zeichen), wie bisher `crypto.randomUUID().slice(0, 8)`. */
export function shortId(): string {
  return randomUuid().slice(0, 8);
}
