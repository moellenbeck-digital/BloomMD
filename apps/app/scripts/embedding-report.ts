/** `bun run --cwd apps/app embedding:report`: read-only report of the semantic search for operations (#800, W12-10). See src/lib/embedding-report.ts. */
import { runReportCommand } from "../src/lib/embedding-report";

process.exit(await runReportCommand(process.argv.slice(2), { env: process.env }));
