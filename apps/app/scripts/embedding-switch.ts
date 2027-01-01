/** `bun run --cwd apps/app embedding:switch --workspace <id> --on|--off`: switches the semantic search of one workspace on or off (#801). See src/lib/embedding-switch.ts. */
import { runSwitchCommand } from "../src/lib/embedding-switch";

process.exit(await runSwitchCommand(process.argv.slice(2), { env: process.env }));
