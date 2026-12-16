import { describe, expect, mock, test } from "bun:test";

// Ticket #1048: the start page forwards to /app and keeps a valid `?lang=`.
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

const { default: HomePage } = await import("./page");

async function startTarget(lang: string | string[] | undefined) {
  try {
    await HomePage({ searchParams: Promise.resolve(lang === undefined ? {} : { lang }) });
  } catch (error) {
    if (error instanceof RedirectSignal) return error.target;
    throw error;
  }
  return null;
}

describe("start page redirect (#1048)", () => {
  test("lang=en leads to the English app", async () => {
    expect(await startTarget("en")).toBe("/app?lang=en");
    expect(await startTarget("EN")).toBe("/app?lang=en");
  });

  test("without lang the start stays /app (German)", async () => {
    expect(await startTarget(undefined)).toBe("/app");
  });

  test("lang=de and invalid values start on /app without a pass-through", async () => {
    expect(await startTarget("de")).toBe("/app");
    expect(await startTarget("fr")).toBe("/app");
    expect(await startTarget("//evil.example")).toBe("/app");
    expect(await startTarget(["en", "de"])).toBe("/app");
  });
});
