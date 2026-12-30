import { describe, expect, test } from "bun:test";
import { DELETE, GET } from "./route";

describe("/mcp", () => {
  test("GET (SSE stream) and DELETE (session) are 405: the server is stateless", async () => {
    for (const handler of [GET, DELETE]) {
      const response = await handler();
      expect(response.status).toBe(405);
      expect(response.headers.get("Allow")).toBe("POST");
    }
  });
});
