/** `bun run --cwd apps/app embedding:worker [--once]`: works off the embedding queue (#693, W12-5). See src/lib/embedding-indexer-cli.ts. */
import { runWorkerCommand } from "../src/lib/embedding-indexer-cli";

const controller = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => controller.abort());
process.exit(await runWorkerCommand(process.argv.slice(2), { env: process.env, signal: controller.signal }));
