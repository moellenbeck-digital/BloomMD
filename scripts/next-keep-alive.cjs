// Test servers only (#1255). Playwright's request context reuses idle connections, and Node closes them after 5 s.
// While the server is busy (`next dev` compiling a route) a request can arrive on a connection whose 5 s have just run
// out: the server closes it unread and the test fails with "read ECONNRESET" / "socket hang up". `next start` has
// `--keepAliveTimeout` for this, `next dev` has no such option, so this file is preloaded with `node --require`.
const http = require("node:http");

const KEEP_ALIVE_MS = 65_000;
const listen = http.Server.prototype.listen;

http.Server.prototype.listen = function listenWithLongKeepAlive(...args) {
  this.keepAliveTimeout = KEEP_ALIVE_MS;
  return listen.apply(this, args);
};
