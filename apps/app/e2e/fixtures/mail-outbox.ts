import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Mail outbox of the open-signup suite. The app writes mails here instead of sending them when
 * `BLOOMMD_E2E_TEST_MODE=1` and `BLOOMMD_E2E_MAIL_OUTBOX` are set (see `lib/email.ts`). The file is
 * append-only; tests find their mail by their own unique address.
 */
export const MAIL_OUTBOX_PATH = join(tmpdir(), "bloommd-e2e-open-signup-mail.jsonl");

interface OutboxMail {
  to: string;
  subject: string;
  text: string;
}

function parseMails(raw: string, to?: string): OutboxMail[] {
  const lines = raw.split("\n");
  // A reader may catch the writer in the middle of the last line; every complete mail ends with a newline.
  lines.pop();
  return lines
    .filter(Boolean)
    .map((line) => JSON.parse(line) as OutboxMail)
    .filter((mail) => !to || mail.to.toLowerCase() === to.toLowerCase());
}

export function readMails(to?: string): OutboxMail[] {
  if (!existsSync(MAIL_OUTBOX_PATH)) return [];
  return parseMails(readFileSync(MAIL_OUTBOX_PATH, "utf8"), to);
}

/**
 * Path and query of the newest link in a mail to `to` whose URL contains `pathPart`, or null while
 * no such mail exists. Only path and query are returned: a production server builds mail links for
 * the public app domain, and the test must stay on its own origin.
 */
export function latestLink(to: string, pathPart: string): string | null {
  return newestLink(readMails(to), pathPart);
}

function newestLink(mails: OutboxMail[], pathPart: string): string | null {
  for (const mail of [...mails].reverse()) {
    const link = mail.text.split(/\s+/).find((word) => /^https?:\/\//.test(word) && word.includes(pathPart));
    if (link) {
      const url = new URL(link);
      return `${url.pathname}${url.search}`;
    }
  }
  return null;
}

/**
 * Mails for the specs that also run against a test system. `PLAYWRIGHT_MAIL_OUTBOX` names the outbox: a file path, or
 * an http(s) URL that serves the same JSON lines (404 while the app has not written a mail yet). Without it the local
 * file above is read. Error messages never contain the value: it names an internal host.
 */
export async function outboxMails(to?: string): Promise<OutboxMail[]> {
  const source = process.env.PLAYWRIGHT_MAIL_OUTBOX?.trim() || MAIL_OUTBOX_PATH;
  if (!/^https?:\/\//i.test(source)) return existsSync(source) ? parseMails(readFileSync(source, "utf8"), to) : [];
  const response = await fetch(source, { cache: "no-store", signal: AbortSignal.timeout(10_000) }).catch((error: unknown) => {
    throw new Error(`PLAYWRIGHT_MAIL_OUTBOX ist nicht erreichbar (${error instanceof Error ? error.name : "Fehler"})`);
  });
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`PLAYWRIGHT_MAIL_OUTBOX antwortet mit HTTP ${response.status}`);
  return parseMails(await response.text(), to);
}

/** Like `latestLink`, read through `outboxMails`. */
export async function outboxLink(to: string, pathPart: string): Promise<string | null> {
  return newestLink(await outboxMails(to), pathPart);
}
