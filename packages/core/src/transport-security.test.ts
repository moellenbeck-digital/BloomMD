import { describe, expect, test } from "bun:test";
import { isPlainHttpRequest, STRICT_TRANSPORT_SECURITY } from "./transport-security";

describe("isPlainHttpRequest (#894)", () => {
  test("https request without forwarded header is not http", () => {
    expect(isPlainHttpRequest(null, "https:")).toBe(false);
    expect(isPlainHttpRequest(undefined, "https:")).toBe(false);
  });

  test("http request without forwarded header is http", () => {
    expect(isPlainHttpRequest(null, "http:")).toBe(true);
    expect(isPlainHttpRequest(undefined, "HTTP:")).toBe(true);
  });

  test("x-forwarded-proto wins over the request protocol", () => {
    expect(isPlainHttpRequest("http", "https:")).toBe(true);
    expect(isPlainHttpRequest("https", "http:")).toBe(false);
    expect(isPlainHttpRequest(" HTTP ", "https:")).toBe(true);
  });

  test("in doubt the headers stay set: empty, unknown or mixed values are not http", () => {
    expect(isPlainHttpRequest("", "http:")).toBe(false);
    expect(isPlainHttpRequest("ws", "http:")).toBe(false);
    expect(isPlainHttpRequest("http, https", "http:")).toBe(false);
    expect(isPlainHttpRequest("https,http", "http:")).toBe(false);
  });

  test("a chain of only http hops is http", () => {
    expect(isPlainHttpRequest("http, http", "https:")).toBe(true);
  });

  test("HSTS value is unchanged", () => {
    expect(STRICT_TRANSPORT_SECURITY).toBe("max-age=63072000; includeSubDomains; preload");
  });
});
