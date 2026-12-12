import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { proxy } from "./proxy";

describe("marketing proxy", () => {
  test("rewrites the public desktop update path and marks the internal request", () => {
    const response = proxy(new NextRequest("https://bloommd.io/_desktop-updates/stable-macos-arm64-update.json"));

    expect(response.headers.get("x-middleware-rewrite")).toBe("https://bloommd.io/desktop-updates/stable-macos-arm64-update.json");
    expect(response.headers.get("x-middleware-request-x-bloommd-desktop-proxy")).toBe("1");
  });

  test("does not expose the implementation route directly", () => {
    const response = proxy(new NextRequest("https://bloommd.io/desktop-updates/stable-macos-arm64-update.json"));
    expect(response.status).toBe(404);
  });

  test("lets the well-known association files and /open pass untouched", () => {
    for (const url of [
      "https://bloommd.io/.well-known/apple-app-site-association",
      "https://bloommd.io/.well-known/assetlinks.json",
      "https://bloommd.io/open?path=x.md&node=a",
      "https://bloommd.io/open/Doc-1?node=a",
    ]) {
      const response = proxy(new NextRequest(url));
      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("x-middleware-rewrite")).toBeNull();
    }
  });

  test("rewrites the public Plausible paths to the internal handlers without redirect or gate", () => {
    const script = proxy(new NextRequest("https://bloommd.io/_plausible/js/script.js"));
    expect(script.status).toBe(200);
    expect(script.headers.get("location")).toBeNull();
    expect(script.headers.get("x-middleware-rewrite")).toBe("https://bloommd.io/plausible-proxy/script");
    expect(script.headers.get("x-middleware-request-x-bloommd-plausible-proxy")).toBe("1");

    const event = proxy(new NextRequest("https://bloommd.io/_plausible/api/event", { method: "POST", body: "{}" }));
    expect(event.status).toBe(200);
    expect(event.headers.get("location")).toBeNull();
    expect(event.headers.get("x-middleware-rewrite")).toBe("https://bloommd.io/plausible-proxy/event");
  });

  test("does not expose the Plausible handlers directly or proxy other /_plausible paths", () => {
    expect(proxy(new NextRequest("https://bloommd.io/plausible-proxy/event", { method: "POST", body: "{}" })).status).toBe(404);
    expect(proxy(new NextRequest("https://bloommd.io/plausible-proxy/script")).status).toBe(404);
    for (const url of ["https://bloommd.io/_plausible/admin", "https://bloommd.io/_plausible/js/other.js", "https://bloommd.io/_plausible/api/event/x"]) {
      expect(proxy(new NextRequest(url)).headers.get("x-middleware-rewrite")).toBeNull();
    }
  });
});

describe("marketing proxy: transport-security headers by protocol (#894)", () => {
  const hsts = "max-age=63072000; includeSubDomains; preload";
  const originalEnv = process.env.NODE_ENV;
  const env = process.env as Record<string, string | undefined>;
  beforeEach(() => {
    env.NODE_ENV = "production";
  });
  afterEach(() => {
    env.NODE_ENV = originalEnv;
  });

  const at = (url: string, headers: Record<string, string> = {}) => proxy(new NextRequest(url, { headers }));
  const upgrades = (response: Response) => (response.headers.get("content-security-policy") ?? "").split("; ").includes("upgrade-insecure-requests");

  test("https keeps HSTS and upgrade-insecure-requests", () => {
    const response = at("https://bloommd.io/");
    expect(response.headers.get("strict-transport-security")).toBe(hsts);
    expect(upgrades(response)).toBe(true);
  });

  test("plain http without a forwarded header drops both, every other CSP directive stays", () => {
    const response = at("http://10.1.2.3:3001/");
    expect(response.headers.get("strict-transport-security")).toBeNull();
    expect(upgrades(response)).toBe(false);
    const csp = response.headers.get("content-security-policy") ?? "";
    for (const directive of ["default-src \x27self\x27", "frame-ancestors \x27none\x27", "object-src \x27none\x27", "form-action \x27self\x27", "manifest-src \x27self\x27"]) {
      expect(csp).toContain(directive);
    }
  });

  test("x-forwarded-proto decides over the request protocol", () => {
    const behindTls = at("http://10.1.2.3:3001/", { "x-forwarded-proto": "https" });
    expect(behindTls.headers.get("strict-transport-security")).toBe(hsts);
    expect(upgrades(behindTls)).toBe(true);
    const forwardedHttp = at("https://bloommd.io/", { "x-forwarded-proto": "http" });
    expect(forwardedHttp.headers.get("strict-transport-security")).toBeNull();
    expect(upgrades(forwardedHttp)).toBe(false);
  });

  test("in doubt (empty or mixed forwarded value) both stay set", () => {
    for (const value of ["", "http, https"]) {
      const response = at("http://10.1.2.3:3001/", { "x-forwarded-proto": value });
      expect(response.headers.get("strict-transport-security")).toBe(hsts);
      expect(upgrades(response)).toBe(true);
    }
  });

  test("early responses carry the headers by the same rule", () => {
    expect(at("https://bloommd.io/_next/static/x.js.map").headers.get("strict-transport-security")).toBe(hsts);
    expect(at("http://10.1.2.3:3001/_next/static/x.js.map").headers.get("strict-transport-security")).toBeNull();
  });
});
