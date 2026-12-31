/** #1275: the version returned after a cloud node write must be the one the next write can build on. */
import { expect, test } from "bun:test";
import { applyKnowledgeNodes } from "@bloommd/core/knowledge";
import { stampKnowledgeWrite } from "@bloommd/core/knowledge-release";
import { parseFile } from "@bloommd/core";
import { KnowledgeService } from "./knowledge-service";
import { CloudKnowledgeStore } from "./knowledge-store";

const KNOWLEDGE = "---\nstatus: neu\nowner: A\n---\n\n# Root\n";
const RELEASED = stampKnowledgeWrite(null, KNOWLEDGE, "Token").replace("status: neu", "status: neu\nfreigabe: freigegeben");

/**
 * Stand-in for the server behind the real `CloudKnowledgeStore`: node operations stamp the TOKEN's name, the client
 * then saves again (PUT) under its `--name`. `foreign` is the point where somebody else saves right after.
 */
function server(markdown: string, { foreign, versionInPut = true }: { foreign?: "after-nodes" | "after-put"; versionInPut?: boolean } = {}) {
  const state = { markdown, version: 8, puts: 0 };
  const foreignSave = () => {
    state.markdown = `${state.markdown}\n## Fremd\n`;
    state.version += 1;
  };
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (method === "POST" && url.pathname.endsWith("/nodes")) {
      const change = applyKnowledgeNodes(state.markdown, body.nodes);
      state.markdown = stampKnowledgeWrite(state.markdown, change.markdown, "Token");
      state.version += 1;
      const applied = { ids: change.ids, created: change.created, updated: change.updated, version: state.version };
      if (foreign === "after-nodes") foreignSave();
      return Response.json(applied);
    }
    if (method === "PUT") {
      if (body.expectedVersion !== state.version) return Response.json({ error: "conflict" }, { status: 409 });
      state.markdown = body.markdown;
      state.version += 1;
      state.puts += 1;
      const storage = { version: state.version };
      if (foreign === "after-put") foreignSave();
      return Response.json(versionInPut ? { storage } : {});
    }
    if (method === "GET" && url.pathname === "/api/mindmaps/m.md") {
      const document = parseFile("m.md", state.markdown);
      return Response.json({ ...document, nodes: Object.fromEntries(document.nodes), storage: { version: state.version } });
    }
    return Response.json({ error: "not found" }, { status: 404 });
  }) as unknown as typeof fetch;
  const store = new CloudKnowledgeStore({ url: "https://bloommd.invalid", token: "t", stateDir: "/nonexistent", fetch: fetcher });
  return { state, service: new KnowledgeService(store, "Name") };
}

const add = (ref: string, title: string) => ({ path: "m.md", nodes: [{ ref, title }] });

for (const [name, markdown] of [["knowledge map", KNOWLEDGE], ["released map", RELEASED], ["plain map", "# Root\n"]] as const) {
  test(`${name}: the returned version is accepted by the next write`, async () => {
    const { state, service } = server(markdown);
    const first = await service.updateMap(add("a", "Eins"));
    expect(first.version).toBe(String(state.version));
    const second = await service.updateMap({ ...add("b", "Zwei"), version: first.version });
    expect(second.version).toBe(String(state.version));
  });
}

for (const foreign of ["after-nodes", "after-put"] as const) {
  test(`a foreign change ${foreign} stays a conflict`, async () => {
    const { state, service } = server(KNOWLEDGE, { foreign });
    const first = await service.updateMap(add("a", "Eins"));
    expect(first.version).not.toBe(String(state.version));
    await expect(service.updateMap({ ...add("b", "Zwei"), version: first.version })).rejects.toThrow("changed since version");
  });
}

test("a PUT answer without a version keeps the version of the node write", async () => {
  const { state, service } = server(KNOWLEDGE, { foreign: "after-put", versionInPut: false });
  const first = await service.updateMap(add("a", "Eins"));
  expect(state.puts).toBe(1);
  expect(first.version).toBe(String(state.version - 2));
});
