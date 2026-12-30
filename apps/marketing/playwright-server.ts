export function nextServerCommand(port: number): string {
  // Keep-alive of the test servers: see `scripts/next-keep-alive.cjs` (#1255).
  if (process.env.PLAYWRIGHT_SERVER_MODE === "production") return `bunx next start -p ${port} --keepAliveTimeout 65000`;
  const preload = "--require ../../scripts/next-keep-alive.cjs";
  return process.env.CI
    ? `NODE_OPTIONS='${preload}' bunx next dev -p ${port}`
    : `NODE_OPTIONS="$NODE_OPTIONS ${preload}" bun run dev -- -p ${port}`;
}
