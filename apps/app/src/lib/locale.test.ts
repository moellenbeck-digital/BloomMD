import { describe, expect, test } from "bun:test";
import { getAppLocale, setLocaleParam, withAppLocale } from "./locale";

describe("setLocaleParam", () => {
  test("adds lang to a path without query", () => {
    expect(setLocaleParam("/app", "en")).toBe("/app?lang=en");
  });

  test("replaces an existing lang and keeps other parameters and the hash", () => {
    expect(setLocaleParam("/app?workspace=w1&lang=de&file=a.md#top", "en")).toBe("/app?workspace=w1&lang=en&file=a.md#top");
  });

  test("keeps German explicit so a reload does not depend on the default", () => {
    expect(setLocaleParam("/app?lang=en", "de")).toBe("/app?lang=de");
  });

  test("the result is read back as the same locale by the server", () => {
    const search = new URL(setLocaleParam("/app", "en"), "http://x").searchParams.get("lang");
    expect(getAppLocale(search)).toBe("en");
  });
});

describe("withAppLocale", () => {
  test("appends with ? or &", () => {
    expect(withAppLocale("/account", "en")).toBe("/account?lang=en");
    expect(withAppLocale("/account?a=1", "de")).toBe("/account?a=1&lang=de");
  });
});
