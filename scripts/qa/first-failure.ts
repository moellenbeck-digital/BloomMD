import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";

// Public logs: never print arbitrary trace content, including test titles, URLs, inputs or attachments.
// Read only the test runner's timeline. Browser snapshots, cookies and network bodies stay on the runner.
const signals = [
  "rename-mindmap-dialog", "rename-mindmap-area", "rename-mindmap-error", "file-drawer",
  "mindmap-node", "node-editor", "node-kind-select", "node-task-assignee", "sync-status",
  "sync-offline-pending", "intercepts pointer events", "element(s) not found", "Timeout",
  "Received: visible", "Received: hidden", "Synced", "Synchronisiert",
];

interface Event {
  type: string;
  method?: string;
  message?: string;
  stack?: { file: string; line: number }[];
}

export function firstFailure(timeline: string): string {
  const recent: string[] = [];
  for (const line of timeline.split("\n")) {
    if (!line) continue;
    const event = JSON.parse(line) as Event;
    if (event.type !== "error" && !(event.type === "before" && ["expect", "pw:api"].includes(event.method ?? ""))) continue;
    const frame = event.stack?.find(({ file }) => file.endsWith(".spec.ts"));
    if (frame && Number.isSafeInteger(frame.line)) {
      const file = basename(frame.file);
      const known = /^[a-z0-9-]+\.spec\.ts$/.test(file) && existsSync(join(import.meta.dir, "../../apps/app/e2e", file));
      const location = `${known ? file : "spec"}:${frame.line}`;
      if (recent.at(-1) !== location) recent.push(location);
    }
    if (event.type === "error") {
      const found = signals.filter((signal) => event.message?.includes(signal));
      return `first failure: ${recent.slice(-6).join(" → ")} | signals: ${found.join(", ") || "none"}`;
    }
  }
  return "first failure: no error event recorded";
}

if (import.meta.main) {
  const root = process.argv[2]!;
  if (!existsSync(root)) {
    console.warn("Playwright did not create its result directory.");
    process.exit(0);
  }
  let count = 0;
  for (const dir of readdirSync(root, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const zip = join(root, dir.name, "trace.zip");
    if (!await Bun.file(zip).exists()) continue;
    count++;
    try {
      const trace = Bun.spawnSync(["unzip", "-p", zip, "test.trace"]);
      if (trace.exitCode !== 0) throw new Error("Missing test timeline");
      console.log(firstFailure(trace.stdout.toString()));
    } catch {
      console.warn("First-attempt trace unreadable. See the Playwright result.");
    }
  }
  if (!count) console.warn("No first-attempt trace was recorded.");
}
