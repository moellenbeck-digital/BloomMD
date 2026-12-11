import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { latestLink, mailOutboxSource, MAIL_OUTBOX_PATH, readMails } from "../../e2e/fixtures/mail-outbox";

const originalOutbox = process.env.PLAYWRIGHT_MAIL_OUTBOX;
const cleanups: Array<() => void> = [];

afterEach(() => {
  if (originalOutbox == null) delete process.env.PLAYWRIGHT_MAIL_OUTBOX;
  else process.env.PLAYWRIGHT_MAIL_OUTBOX = originalOutbox;
  while (cleanups.length > 0) cleanups.pop()!();
});

const lines = (...mails: Array<{ to: string; subject: string; text: string }>) => `${mails.map((mail) => JSON.stringify(mail)).join("\n")}\n`;

function serve(handler: (request: Request) => Response): string {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: handler });
  cleanups.push(() => void server.stop(true));
  return `http://127.0.0.1:${server.port}`;
}

describe("mail outbox helper of the e2e specs", () => {
  test("without PLAYWRIGHT_MAIL_OUTBOX the temp path is used", () => {
    delete process.env.PLAYWRIGHT_MAIL_OUTBOX;
    expect(mailOutboxSource()).toBe(MAIL_OUTBOX_PATH);
    process.env.PLAYWRIGHT_MAIL_OUTBOX = "  ";
    expect(mailOutboxSource()).toBe(MAIL_OUTBOX_PATH);
  });

  test("a path is read as a file; a missing file means no mail", async () => {
    const dir = mkdtempSync(join(tmpdir(), "outbox-test-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "outbox.jsonl");
    process.env.PLAYWRIGHT_MAIL_OUTBOX = file;
    expect(await readMails("a@bloommd.local")).toEqual([]);

    writeFileSync(file, lines({ to: "A@bloommd.local", subject: "s", text: "x https://app.example/api/auth/verify-email?token=1 y" }, { to: "b@bloommd.local", subject: "s", text: "-" }));
    expect(await readMails("a@bloommd.local")).toHaveLength(1);
    expect(await readMails()).toHaveLength(2);
  });

  test("an http(s) URL is fetched; 404 means no mail yet", async () => {
    let status = 404;
    const base = serve(() => (status === 404 ? new Response("not found", { status }) : new Response(lines({ to: "a@bloommd.local", subject: "s", text: "t" }))));
    process.env.PLAYWRIGHT_MAIL_OUTBOX = `${base}/_outbox/mail-outbox.jsonl`;
    expect(await readMails("a@bloommd.local")).toEqual([]);
    status = 200;
    expect(await readMails("a@bloommd.local")).toHaveLength(1);
  });

  test("another HTTP error is reported, not read as an empty outbox", async () => {
    const base = serve(() => new Response("boom", { status: 500 }));
    process.env.PLAYWRIGHT_MAIL_OUTBOX = `${base}/_outbox/mail-outbox.jsonl`;
    await expect(readMails("a@bloommd.local")).rejects.toThrow("HTTP 500");
  });

  test("latestLink returns only path and query of the newest matching link, whatever host the mail names", async () => {
    const base = serve(() =>
      new Response(
        lines(
          { to: "a@bloommd.local", subject: "1", text: "Link: https://public.example/api/auth/verify-email?token=old" },
          { to: "a@bloommd.local", subject: "2", text: "Link: https://public.example/api/auth/verify-email?token=new&x=1" },
          { to: "a@bloommd.local", subject: "3", text: "Reset: https://public.example/reset-password?token=r" },
        ),
      ),
    );
    process.env.PLAYWRIGHT_MAIL_OUTBOX = `${base}/_outbox/mail-outbox.jsonl`;
    expect(await latestLink("a@bloommd.local", "/api/auth/verify-email")).toBe("/api/auth/verify-email?token=new&x=1");
    expect(await latestLink("a@bloommd.local", "/reset-password")).toBe("/reset-password?token=r");
    expect(await latestLink("other@bloommd.local", "/reset-password")).toBeNull();
  });
});
