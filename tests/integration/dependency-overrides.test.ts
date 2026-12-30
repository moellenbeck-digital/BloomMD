import { expect, test } from "bun:test";
import { join } from "node:path";

// An override wins over the range a dependency declares, so it can silently hand a package an incompatible version.
test("the brace-expansion override satisfies the range minimatch declares", async () => {
  const root = join(import.meta.dir, "../..");
  const lock = await Bun.file(join(root, "bun.lock")).text();
  const { overrides } = await Bun.file(join(root, "package.json")).json();
  const range = /"minimatch@[^"]+".*?"brace-expansion": "([^"]+)"/.exec(lock)?.[1];

  expect(range).toBeDefined();
  expect(Bun.semver.satisfies(overrides["brace-expansion"], range!)).toBe(true);
});
