#!/usr/bin/env bun
import { WIKI_USAGE, WikiUsageError, runWikiCli } from "./index";

/** Ends the stream and waits until everything written to it is handed over; a reader that is gone does not block. */
function closed(stream: NodeJS.WriteStream): Promise<void> {
  return new Promise((resolve) => {
    if (stream.writableEnded || stream.destroyed) return resolve();
    stream.once("error", () => resolve());
    stream.end(() => resolve());
  });
}

runWikiCli(process.argv.slice(2))
  .then(async (code) => {
    // Bun drops what is still buffered for a pipe when the process exits, so both streams are closed first.
    await Promise.all([closed(process.stdout), closed(process.stderr)]);
    process.exit(code);
  })
  .catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    if (error instanceof WikiUsageError) console.error(`\n${WIKI_USAGE}`);
    process.exit(2);
  });
