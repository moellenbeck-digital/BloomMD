import { beforeEach, describe, expect, mock, test } from "bun:test";
import { accessFor, cloudAreaOf } from "@bloommd/core/agent-ledger";
import { parseFile, serializeForTransport } from "@bloommd/core/parser";
import { effectiveKnowledgeRelease, readKnowledgeRelease } from "@bloommd/core/knowledge-release";
import { hashWikiBody } from "@bloommd/core/wiki";

// An agent token must not keep or set the release of a map through the HTTP write routes (#636).

let agent = true;
let access: "read" | "propose" | "write" = "write";
let maps: Record<string, string> = {};
let written: string[] = [];
let proposals: Array<{ markdown?: string; proposedMarkdown?: string; tool?: string }> = [];
let changes: Array<{ afterVersion?: number | null }> = [];
let version = 7;
let areas: Record<string, "kein" | "write"> = {};

const storage = () => ({ mode: "database" as const, documentId: "22222222-2222-4222-8222-222222222222", workspaceId: "33333333-3333-4333-8333-333333333333", version });

mock.module("../../../lib/auth", () => ({
  getApiRequestIdentity: async () => agent
    ? { authKind: "access-token", userId: "11111111-1111-4111-8111-111111111111", tokenId: "tok-1", agentName: "Kaiju", tokenScope: "write" }
    : { authKind: "session", userId: "11111111-1111-4111-8111-111111111111", email: "tester@example.test" },
}));
mock.module("../../../lib/db", () => ({
  consumeRateLimit: async () => null,
  normalizeUuid: (value: string | undefined) => value ?? null,
  getAgentTokenRights: async () => ({ access, areas }),
  // The database itself shows every map of the workspace.
  listCloudDocuments: async () => ({ documents: Object.keys(maps).map((filename) => ({ filename })) }),
  readCloudDocument: async (_userId: string, filename: string) => (maps[filename] === undefined ? null : { filename, markdown: maps[filename] }),
  createAgentTokenProposal: async (input: (typeof proposals)[number]) => { proposals.push(input); return "p-1"; },
  recordAgentTokenChange: async (input: (typeof changes)[number]) => { changes.push(input); return "c-1"; },
}));
mock.module("../../../lib/agent-audit", () => ({ auditAgentWrite: async () => undefined }));
/** The storage of a token does not show the maps of an area with `kein`. */
const visible = (filename: string) => accessFor({ access, areas }, cloudAreaOf(filename)) !== "kein";
mock.module("../../../lib/mindmap-storage", () => ({
  getMindmapStorage: async () => ({
    mode: "database",
    workspace: { id: "33333333-3333-4333-8333-333333333333" },
    list: async () => Object.keys(maps).filter(visible).map((filename) => ({ filename })),
    read: async (filename: string) => {
      const markdown = visible(filename) ? maps[filename] : undefined;
      if (markdown === undefined) throw new Error("File not found");
      return { ...parseFile(filename, markdown), storage: storage() };
    },
  }),
}));

function store(filename: string, markdown: string) {
  maps[filename] = serializeForTransport(parseFile(filename, markdown));
  written.push(markdown);
  version += 1;
  return { ...parseFile(filename, markdown), storage: storage(), version };
}
let nodeResult = "";
let nodeAgents: Array<string | undefined> = [];
let moved: string[] = [];
class SyncMutationError extends Error {
  constructor(readonly code: string, readonly status: number, message: string) { super(message); }
}
mock.module("../../../lib/sync-room-status", () => ({
  SyncMutationError,
  writeThroughSyncServer: async (_id: string, input: { filename: string; markdown: string }) => store(input.filename, input.markdown),
  createThroughSyncServer: async (input: { filename: string; markdown: string }) => store(input.filename, input.markdown),
  applyKnowledgeNodesThroughSyncServer: async (_id: string, input: { agent?: string }) => {
    nodeAgents.push(input.agent);
    maps["rules – rule.md"] = nodeResult;
    version += 1;
    return { storage: storage(), version, created: ["n1"], updated: [], ids: {} };
  },
  renameThroughSyncServer: async (_id: string, input: { filename: string; newFilename: string }) => {
    moved.push(`${input.filename} -> ${input.newFilename}`);
    return { success: true, newFilename: input.newFilename, version: version + 1 };
  },
  deleteThroughSyncServer: async (_id: string, input: { filename: string }) => {
    moved.push(`delete ${input.filename}`);
    return { deleted: input.filename };
  },
  applyNodeContentThroughSyncServer: async () => { throw new Error("not used"); },
  isSyncRoomActive: async () => false,
  fetchSyncRoomStatus: async () => { throw new Error("not used"); },
}));

const { POST } = await import("./route");
const { PUT, PATCH, DELETE } = await import("./[filename]/route");
const { applyNodeOperations } = await import("../../../lib/knowledge-nodes-api");

const headers = { "Content-Type": "application/json", Origin: "https://bloommd.app" };
const put = (filename: string, markdown: string, extra: Record<string, unknown> = {}) =>
  PUT(new Request(`https://bloommd.app/api/mindmaps/${encodeURIComponent(filename)}`, { method: "PUT", headers, body: JSON.stringify({ markdown, ...extra }) }), { params: Promise.resolve({ filename }) });
const post = (filename: string, markdown: string) =>
  POST(new Request("https://bloommd.app/api/mindmaps", { method: "POST", headers, body: JSON.stringify({ filename, markdown }) }));

const rename = (filename: string, newFilename: string) =>
  PATCH(new Request(`https://bloommd.app/api/mindmaps/${encodeURIComponent(filename)}`, { method: "PATCH", headers, body: JSON.stringify({ newFilename }) }), { params: Promise.resolve({ filename }) });
const remove = (filename: string) =>
  DELETE(new Request(`https://bloommd.app/api/mindmaps/${encodeURIComponent(filename)}`, { method: "DELETE", headers }), { params: Promise.resolve({ filename }) });

const seen = (markdown: string) => serializeForTransport(parseFile("rules – rule.md", markdown));
const hashOf = (body: string) => hashWikiBody(seen(`---\ntype: Learning\n---\n\n${body}`));
const released = (body: string, more = "") =>
  `---\ntype: Learning\nautor: "Human"\nfreigabe: "freigegeben"\nfreigegeben_von: "Max"\nfreigegeben_am: "2026-01-01"\nfreigegeben_hash: "${hashOf(body)}"\n${more}---\n\n${body}`;
const OLD = "# Rule\n\nPay after review.\n";
const NEW = "# Rule\n\nPay at once.\n";
const state = (filename: string) => effectiveKnowledgeRelease(seen(maps[filename]!));
const fields = (filename: string) => readKnowledgeRelease(seen(maps[filename]!));

beforeEach(() => {
  agent = true;
  access = "write";
  maps = { "rules – rule.md": released(OLD) };
  written = [];
  proposals = [];
  changes = [];
  version = 7;
  nodeAgents = [];
  moved = [];
  areas = {};
});

describe("PUT with an agent token", () => {
  test("starts from a released rule", () => expect(state("rules – rule.md")).toBe("freigegeben"));

  test("a changed text loses the release although the agent keeps the fields", async () => {
    expect((await put("rules – rule.md", released(OLD).replace(OLD, NEW))).status).toBe(200);
    expect(state("rules – rule.md")).toBe("zur-freigabe");
    expect(fields("rules – rule.md").freigegeben_von).toBeUndefined();
    expect(fields("rules – rule.md").autor).toBe("Kaiju");
  });

  test("a recomputed hash does not help", async () => {
    await put("rules – rule.md", released(NEW));
    expect(state("rules – rule.md")).toBe("zur-freigabe");
    expect(fields("rules – rule.md").freigegeben_hash).toBeUndefined();
  });

  test("a sign-off in status/verified does not release", async () => {
    const forged = `---\ntype: Learning\nstatus: bestätigt\nverified:\n  - by: Max\n    at: "2026-01-01"\n    content_hash: "${hashOf(NEW)}"\n---\n\n${NEW}`;
    await put("rules – rule.md", forged);
    expect(state("rules – rule.md")).toBe("zur-freigabe");
  });

  test("a sign-off made for the text as readers get it later does not release", async () => {
    // This text changes once more between being stored and being read.
    const body = "# R\n\nhttp://a.b/_c_\n  &#10;\n&amp;\n";
    const later = hashWikiBody(seen(seen(`---\ntype: Learning\nstatus: bestätigt\n---\n\n${body}`)));
    expect(later).not.toBe(hashWikiBody(seen(`---\ntype: Learning\nstatus: bestätigt\n---\n\n${body}`)));
    await post("rules/new.md", `---\ntype: Learning\nstatus: bestätigt\nverified:\n  - by: Max\n    at: "2026-01-01"\n    content_hash: "${later}"\n---\n\n${body}`);
    expect(state("rules – new.md")).toBe("zur-freigabe");
  });

  test("a line break trick does not remove the reviewer list", async () => {
    maps["rules – index.md"] = "---\nautor: carol\nreviewers:\n  - alice\n---\n\n# Index\n";
    const response = await put("rules – index.md", "---\nautor: zzz\rreviewers: [alice]\n---\n\n# Index changed\n");
    expect(maps["rules – index.md"]).toContain("alice");
    expect(response.status).toBeGreaterThanOrEqual(400);
  });

  test("a release the agent may not give is refused, not reported as saved", async () => {
    maps["rules – index.md"] = "---\nreviewers:\n  - Other tool name\n---\n\n# Index\n";
    maps["rules – rule.md"] = `---\ntype: Learning\nautor: "Other"\nfreigabe: "zur-freigabe"\n---\n\n${OLD}`;
    const response = await put("rules – rule.md", `---\ntype: Learning\nautor: "Other"\nfreigabe: "freigegeben"\nfreigegeben_von: "Other tool name"\n---\n\n${OLD}`);
    expect(response.status).toBe(403);
    expect(written).toHaveLength(0);
  });

  test("a second index map without a list does not hide the reviewers of the area", async () => {
    // Newest first, as the database lists the maps: the later map comes before the real index.
    maps = {
      "rules – x – index.md": "# Shadow\n",
      "rules – index.md": "---\nreviewers:\n  - Max\n---\n\n# Index\n",
      "index.md": "---\nreviewers:\n  - Kaiju\n---\n\n# Top\n",
      "rules – rule.md": `---\ntype: Learning\nautor: "Other"\nfreigabe: "zur-freigabe"\n---\n\n${OLD}`,
    };
    const response = await put("rules – rule.md", `---\ntype: Learning\nautor: "Other"\nfreigabe: "freigegeben"\nfreigegeben_von: "Kaiju"\n---\n\n${OLD}`);
    expect(response.status).toBe(403);
    expect(state("rules – rule.md")).toBe("zur-freigabe");
  });

  test("fields that cannot be set are a clear refusal, not a server error", async () => {
    const response = await put("rules – rule.md", `---\ntype: Learning\rfreigabe: freigegeben\n---\n\n${NEW}`);
    expect(response.status).toBe(400);
    expect(written).toHaveLength(0);
  });

  test("frontmatter alone does not release a draft", async () => {
    maps["rules – rule.md"] = `---\ntype: Learning\nfreigabe: "entwurf"\n---\n\n${OLD}`;
    expect((await put("rules – rule.md", released(OLD))).status).toBe(403);
    expect(state("rules – rule.md")).toBe("entwurf");
    expect(fields("rules – rule.md").freigegeben_von).toBeUndefined();
  });

  test("an unchanged released map stays released", async () => {
    await put("rules – rule.md", maps["rules – rule.md"]!);
    expect(state("rules – rule.md")).toBe("freigegeben");
    expect(fields("rules – rule.md").freigegeben_von).toBe("Max");
  });

  test("overwrite does not skip the rule", async () => {
    await put("rules – rule.md", released(NEW), { overwrite: true });
    expect(state("rules – rule.md")).toBe("zur-freigabe");
  });

  test("a stale version is a conflict", async () => {
    expect((await put("rules – rule.md", released(NEW), { expectedVersion: 3 })).status).toBe(409);
    expect(written).toHaveLength(0);
  });

  test("a proposal carries no release", async () => {
    access = "propose";
    expect((await put("rules – rule.md", released(NEW), { agentMeta: { tool: "bloommd_undo" } })).status).toBe(202);
    expect(effectiveKnowledgeRelease(proposals[0]!.proposedMarkdown ?? proposals[0]!.markdown!)).toBe("zur-freigabe");
    expect(proposals[0]!.tool).not.toBe("bloommd_undo");
  });

  test("a listed reviewer who is not the author still releases", async () => {
    maps["rules – index.md"] = "---\nreviewers:\n  - Kaiju\n---\n\n# Index\n";
    maps["rules – rule.md"] = `---\ntype: Learning\nautor: "Other"\nfreigabe: "zur-freigabe"\n---\n\n${OLD}`;
    await put("rules – rule.md", `---\ntype: Learning\nautor: "Other"\nfreigabe: "freigegeben"\nfreigegeben_von: "Kaiju"\nfreigegeben_am: "1999-01-01"\n---\n\n${OLD}`);
    expect(state("rules – rule.md")).toBe("freigegeben");
    expect(fields("rules – rule.md").freigegeben_hash).toBe(hashOf(OLD));
    expect(fields("rules – rule.md").freigegeben_am).not.toBe("1999-01-01");
  });

  test("the author does not release their own map, even by renaming the author", async () => {
    maps["rules – index.md"] = "---\nreviewers:\n  - Kaiju\n---\n\n# Index\n";
    maps["rules – rule.md"] = `---\ntype: Learning\nautor: "Kaiju"\nfreigabe: "zur-freigabe"\n---\n\n${OLD}`;
    await put("rules – rule.md", `---\ntype: Learning\nautor: "Other"\nfreigabe: "freigegeben"\nfreigegeben_von: "Kaiju"\n---\n\n${OLD}`);
    expect(state("rules – rule.md")).toBe("zur-freigabe");
    expect(fields("rules – rule.md").autor).toBe("Kaiju");
  });

  test("an agent does not put itself on the reviewer list", async () => {
    maps["rules – index.md"] = "---\nreviewers: []\n---\n\n# Index\n";
    const response = await put("rules – index.md", "---\nreviewers:\n  - Kaiju\n---\n\n# Index\n");
    expect(response.status).toBe(403);
    expect(written).toHaveLength(0);
  });
});

describe("POST with an agent token", () => {
  test("a new map does not start as released", async () => {
    await post("rules/new.md", released(NEW));
    expect(state("rules – new.md")).toBe("zur-freigabe");
    expect(fields("rules – new.md").freigegeben_von).toBeUndefined();
  });

  test("a new index map names no reviewers", async () => {
    expect((await post("other/index.md", "---\nreviewers:\n  - Kaiju\n---\n\n# Index\n")).status).toBe(403);
    expect((await post("empty/index.md", "---\nreviewers: []\n---\n\n# Index\n")).status).toBeLessThan(300);
  });

  test("a proposed new map carries no release", async () => {
    access = "propose";
    await post("rules/new.md", released(NEW));
    const proposed = readKnowledgeRelease(proposals[0]!.proposedMarkdown ?? proposals[0]!.markdown!);
    expect(proposed.freigabe).toBe("zur-freigabe");
    expect(proposed.freigegeben_von).toBeUndefined();
  });
});

describe("node routes with an agent token", () => {
  const nodes = () => applyNodeOperations(new Request("https://bloommd.app/api/mindmaps/x/nodes", { method: "POST", headers, body: "{}" }), "rules – rule.md", () => [{ title: "At once" }], { tool: "api:nodes", unknownNode: "invalid" });

  // The sync server takes back the release inside the same change (packages/sync, agent-node-write.test.ts).
  test("name the agent to the sync server and write nothing afterwards", async () => {
    nodeResult = released(OLD).replace(OLD, NEW);
    const response = await nodes();
    expect(response.status).toBeLessThan(300);
    expect(nodeAgents).toEqual(["Kaiju"]);
    expect(written).toHaveLength(0);
    expect((await response.json() as { version: number }).version).toBe(version);
    expect(changes[0]!.afterVersion).toBe(version);
  });

  test("of a person name no agent", async () => {
    agent = false;
    nodeResult = released(OLD);
    expect((await nodes()).status).toBeLessThan(300);
    expect(nodeAgents).toEqual([undefined]);
  });
});

describe("an agent token cannot change who reviews by deleting or moving maps", () => {
  const LIST = "---\nreviewers:\n  - anna\n---\n\n# Index\n";
  const TOP = "---\nreviewers:\n  - Kaiju\n---\n\n# Top\n";
  beforeEach(() => {
    maps = { "index.md": TOP, "rules – index.md": LIST, "rules – rule.md": released(OLD), "open – note.md": "# Note\n" };
  });

  test("a map with a reviewer list is neither deleted nor renamed", async () => {
    expect((await remove("rules – index.md")).status).toBe(403);
    expect((await rename("rules – index.md", "rules – old.md")).status).toBe(403);
    expect((await rename("index.md", "open – index.md")).status).toBe(403);
    expect(moved).toEqual([]);
  });

  test("an invalid list counts as a list", async () => {
    maps["rules – index.md"] = "---\nreviewers: 5\n---\n\n# Index\n";
    expect((await remove("rules – index.md")).status).toBe(403);
    expect(moved).toEqual([]);
  });

  test("a map does not move to an area with other reviewers", async () => {
    expect((await rename("rules – rule.md", "open – rule.md")).status).toBe(403);
    expect((await rename("open – note.md", "rules – note.md")).status).toBe(403);
    expect(moved).toEqual([]);
  });

  test("renaming inside an area, moving between equally reviewed areas and deleting a plain map still work", async () => {
    expect((await rename("rules – rule.md", "rules – rule 2.md")).status).toBe(200);
    expect((await rename("open – note.md", "other – note.md")).status).toBe(200);
    expect((await remove("rules – rule.md")).status).toBe(200);
    expect(moved).toHaveLength(3);
  });

  test("a person is not limited", async () => {
    agent = false;
    expect((await remove("rules – index.md")).status).toBe(200);
    expect((await rename("rules – rule.md", "open – rule.md")).status).toBe(200);
  });
});

describe("a reviewer list the token cannot see", () => {
  const FILE = "rules › sub – rule.md";
  const TOP = "---\nreviewers:\n  - Kaiju\n---\n\n# Top\n";
  const waiting = `---\ntype: Learning\nautor: "Human"\nfreigabe: "zur-freigabe"\n---\n\n${OLD}`;
  const release = () => put(FILE, waiting.replace('freigabe: "zur-freigabe"', 'freigabe: "freigegeben"\nfreigegeben_von: "Kaiju"'));
  // With `kein` on "rules" the token cannot read the list of that level. It counts all the same.
  beforeEach(() => {
    maps = { "index.md": TOP, "rules – index.md": "---\nreviewers:\n  - anna\n---\n\n# Index\n", [FILE]: waiting };
    areas = { rules: "kein", "rules/sub": "write" };
  });

  test("nobody else is switched on", async () => {
    expect((await release()).status).toBe(403);
    expect(written).toEqual([]);
  });

  // Moving the map out, releasing it there and moving it back would skip the hidden list.
  test("the map does not move out from under it, nor back in", async () => {
    expect((await rename(FILE, "open – rule.md")).status).toBe(403);
    maps["open – other.md"] = waiting;
    expect((await rename("open – other.md", "rules › sub – other.md")).status).toBe(403);
    expect(moved).toEqual([]);
  });

  test("a hidden level without a list changes nothing", async () => {
    delete maps["rules – index.md"];
    expect((await release()).status).toBe(200);
  });
});

describe("a person is not affected", () => {
  test("PUT and POST store the Markdown as sent", async () => {
    agent = false;
    await put("rules – rule.md", released(NEW));
    await post("rules/new.md", released(NEW));
    expect(written).toEqual([released(NEW), released(NEW)]);
  });
});
