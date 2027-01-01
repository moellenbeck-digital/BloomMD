import type { MindMapDocument } from "@bloommd/core/browser";
function workspaceQuery(workspaceId?: string | null) {
  return workspaceId ? `?workspace=${encodeURIComponent(workspaceId)}` : "";
}


export function loadMindmap(
  filename: string,
  workspaceId?: string | null,
): Promise<MindMapDocument> {
  return fetch(
    `/api/mindmaps/${encodeURIComponent(filename)}${workspaceQuery(workspaceId)}`,
  )
    .then(async (res) => {
      if (res.status === 404) throw Object.assign(new Error("Document not found"), { name: "DOCUMENT_NOT_FOUND" });
      if (!res.ok) throw new Error(await res.text());
      return res.json();
    })
    .then((data: Omit<MindMapDocument, "nodes"> & { nodes: Record<string, import("@bloommd/core/browser").MindMapNode> }) => ({
      ...data,
      nodes: new Map(Object.entries(data.nodes)),
      rawMarkdown: "",
    }));
}
