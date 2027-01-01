/** `bun run --cwd apps/app embedding:rebuild --workspace <id>`: rebuilds the embedding index of one workspace (#693, W12-5). See src/lib/embedding-indexer-cli.ts. */
import { runRebuildCommand } from "../src/lib/embedding-indexer-cli";

process.exit(await runRebuildCommand(process.argv.slice(2), { env: process.env }));
