import { beforeEach, describe, expect, mock, test } from "bun:test";

// Ticket #1048: the jump from /app to the login page keeps `?lang=` (set per request by proxy.ts as a header).
let localeHeader: string | null = null;
let session: { userId: string } | null = null;

class RedirectSignal extends Error {
  constructor(public readonly target: string) {
    super(`redirect:${target}`);
  }
}

mock.module("next/navigation", () => ({
  redirect: (target: string) => {
    throw new RedirectSignal(target);
  },
}));
mock.module("next/headers", () => ({
  headers: async () => new Headers(localeHeader ? { "x-bloommd-locale": localeHeader } : {}),
}));
mock.module("../../lib/auth", () => ({
  isAuthRequired: () => true,
  getSession: async () => session,
}));
mock.module("../providers", () => ({ Providers: ({ children }: { children: unknown }) => children }));
mock.module("../trial-notice", () => ({ TrialReadonlyNotice: () => null }));

const { default: AppLayout } = await import("./layout");

async function redirectTarget() {
  try {
    await AppLayout({ children: null });
  } catch (error) {
    if (error instanceof RedirectSignal) return error.target;
    throw error;
  }
  return null;
}

describe("/app layout without a session (#1048)", () => {
  beforeEach(() => {
    localeHeader = null;
    session = null;
  });

  test("English start: the login page gets lang=en and returns to the English app", async () => {
    localeHeader = "en";
    const target = new URL((await redirectTarget()) ?? "", "http://x");
    expect(target.pathname).toBe("/login");
    expect(target.searchParams.get("lang")).toBe("en");
    expect(target.searchParams.get("next")).toBe("/app?lang=en");
  });

  test("German start (no lang): unchanged /login?next=/app", async () => {
    localeHeader = "de";
    expect(await redirectTarget()).toBe("/login?next=/app");
  });

  test("an invalid locale value is not carried over", async () => {
    localeHeader = "fr";
    expect(await redirectTarget()).toBe("/login?next=/app");
  });

  test("with a session there is no redirect", async () => {
    localeHeader = "en";
    session = { userId: "u1" };
    expect(await redirectTarget()).toBeNull();
  });
});
