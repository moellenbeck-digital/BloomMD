import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Mail outbox of the specs that follow links from mails. The app writes mails to a file instead of sending them when
 * `BLOOMMD_E2E_TEST_MODE=1` and `BLOOMMD_E2E_MAIL_OUTBOX` are set (see `lib/email.ts`). The outbox is append-only; tests
 * find their mail by their own unique address.
 *
 * Where the specs read it from (`PLAYWRIGHT_MAIL_OUTBOX`):
 * - an `http(s)` URL: the outbox is fetched (a test system whose outbox is only served over HTTP); 404 means "no mail yet";
 * - a path: that file is read (missing file = no mail);
 * - unset: `MAIL_OUTBOX_PATH` in the temp directory (the local suites that start their own server).
 */
export const MAIL_OUTBOX_PATH = join(tmpdir(), "bloommd-e2e-open-signup-mail.jsonl");

export interface OutboxMail {
  to: string;
  subject: string;
  text: string;
}

/** The configured outbox source: `PLAYWRIGHT_MAIL_OUTBOX`, else the temp path. */
export function mailOutboxSource(): string {
  return process.env.PLAYWRIGHT_MAIL_OUTBOX?.trim() || MAIL_OUTBOX_PATH;
}

async function readOutbox(source: string): Promise<string> {
  if (/^https?:\/\//i.test(source)) {
    const response = await fetch(source, { cache: "no-store" });
    if (response.status === 404) return "";
    if (!response.ok) throw new Error(`Mail outbox answered HTTP ${response.status} (PLAYWRIGHT_MAIL_OUTBOX)`);
    return response.text();
  }
  if (!existsSync(source)) return "";
  return readFileSync(source, "utf8");
}

export function parseOutbox(raw: string, to?: string): OutboxMail[] {
  return raw
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as OutboxMail)
    .filter((mail) => !to || mail.to.toLowerCase() === to.toLowerCase());
}

export async function readMails(to?: string): Promise<OutboxMail[]> {
  return parseOutbox(await readOutbox(mailOutboxSource()), to);
}

/**
 * Path and query of the newest link in a mail to `to` whose URL contains `pathPart`, or null while
 * no such mail exists. Only path and query are returned: a production server builds mail links for
 * the public app domain, and the test must stay on its own origin (`PLAYWRIGHT_BASE_URL`).
 */
export async function latestLink(to: string, pathPart: string): Promise<string | null> {
  const mails = (await readMails(to)).reverse();
  for (const mail of mails) {
    const link = mail.text.split(/\s+/).find((word) => /^https?:\/\//.test(word) && word.includes(pathPart));
    if (link) {
      const url = new URL(link);
      return `${url.pathname}${url.search}`;
    }
  }
  return null;
}
