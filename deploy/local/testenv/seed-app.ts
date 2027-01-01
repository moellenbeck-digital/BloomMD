/** Test data of the throwaway environment: one verified account, two maps in its personal workspace. Runs in the web container. */
import { createPasswordUser, markEmailVerified } from "../../../apps/app/src/lib/db";
import { issueSession, sessionCookieName } from "../../../apps/app/src/lib/auth";
import { hashPassword } from "../../../apps/app/src/lib/passwordAuth";

// Throwaway values for a database that only listens on 127.0.0.1 and is deleted on `down`.
export const TEST_EMAIL = "test@bloommd.invalid";
export const TEST_PASSWORD = "Wegwerf-Testzugang-1";

const origin = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
const user = await createPasswordUser({ email: TEST_EMAIL, name: "Testperson", passwordHash: hashPassword(TEST_PASSWORD) });
await markEmailVerified(user.id);
const session = await issueSession({ provider: "password", userId: user.id, email: user.email, name: user.name ?? undefined });
const headers = { Origin: origin, Cookie: `${sessionCookieName()}=${session}`, "Content-Type": "application/json" };

// Without a workspace header the maps land in the personal workspace, which the app opens first.
for (const [filename, markdown] of [
  ["Projekte – Gartenhaus.md", "# Gartenhaus\n\n## Fundament\n\nPunktfundament, Material ist bestellt.\n\n## Dach\n\nNoch offen.\n"],
  ["Projekte – Sommerfest.md", "# Sommerfest\n\n## Ort\n\nHof, Ersatzort ist die Scheune.\n"],
] as const) {
  const response = await fetch("http://127.0.0.1:3000/api/mindmaps", { method: "POST", headers, body: JSON.stringify({ filename, markdown }) });
  if (!response.ok) throw new Error(`POST /api/mindmaps failed with ${response.status}: ${await response.text()}`);
}
console.log("Testdaten angelegt: 1 Konto, 2 Maps.");
process.exit(0);
