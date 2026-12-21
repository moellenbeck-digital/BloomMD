import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { appEnv } from "./production-config.fixture";

// The script is what operators run before a rollout (`bun run release:check`). The unit tests in
// production-config.test.ts cover the rules; this test covers that the script prints the warning (#169).
const script = join(import.meta.dir, "..", "..", "scripts", "release-check.ts");

function runReleaseCheck(env: NodeJS.ProcessEnv) {
  const run = Bun.spawnSync([process.execPath, script], {
    env: { PATH: process.env.PATH ?? "", ...env } as Record<string, string>,
    stdout: "pipe",
    stderr: "pipe",
  });
  return { code: run.exitCode, out: run.stdout.toString(), err: run.stderr.toString() };
}

describe("release:check script (#169)", () => {
  test("warns, but still passes, when BLOOMMD_TRUSTED_PROXY_HEADER is missing", () => {
    const env = appEnv();
    delete env.BLOOMMD_TRUSTED_PROXY_HEADER;
    const result = runReleaseCheck(env);
    expect(result.code).toBe(0);
    expect(result.err).toContain("WARNING: BLOOMMD_TRUSTED_PROXY_HEADER is not set");
    expect(result.out).toContain("passes the static release configuration gate");
  });

  test("prints no warning when the header is set", () => {
    const env = appEnv();
    env.BLOOMMD_TRUSTED_PROXY_HEADER = "cf-connecting-ip";
    const result = runReleaseCheck(env);
    expect(result.code).toBe(0);
    expect(result.err).not.toContain("BLOOMMD_TRUSTED_PROXY_HEADER");
  });

  test("fails on an invalid header name", () => {
    const env = appEnv();
    env.BLOOMMD_TRUSTED_PROXY_HEADER = "x forwarded for";
    const result = runReleaseCheck(env);
    expect(result.code).not.toBe(0);
    expect(result.err).toContain("BLOOMMD_TRUSTED_PROXY_HEADER must be a valid HTTP header name");
  });
});
