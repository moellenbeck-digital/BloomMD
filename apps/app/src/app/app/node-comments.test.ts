import { describe, expect, test } from "bun:test";
import { appendComment, commentDraftToSend, formatCommentTime, NODE_COMMENT_MAX_LENGTH, nodeCommentsUrl, type NodeComment } from "./node-comments";

const comment = (id: string, createdAt: string): NodeComment => ({ id, nodeId: "abc123", body: `Text ${id}`, authorName: "Ada", createdAt });

describe("node comments, helpers of the UI", () => {
  test("shows the time in Europe/Berlin: winter time (UTC+1) and summer time (UTC+2)", () => {
    expect(formatCommentTime("2026-12-22T17:05:00.000Z", "de")).toBe("22.12.2026, 18:05");
    expect(formatCommentTime("2026-07-01T10:30:00.000Z", "de")).toBe("01.07.2026, 12:30");
    expect(formatCommentTime("2026-12-22T17:05:00.000Z", "en")).toBe("22/12/2026, 18:05");
  });

  test("an invalid time gives an empty text instead of throwing", () => {
    expect(formatCommentTime("kaputt", "de")).toBe("");
  });

  test("an empty or blank draft is not sent; the text is sent trimmed", () => {
    expect(commentDraftToSend("")).toBeNull();
    expect(commentDraftToSend("  \n\t ")).toBeNull();
    expect(commentDraftToSend("  Passt so.  ")).toBe("Passt so.");
    expect(commentDraftToSend("x".repeat(NODE_COMMENT_MAX_LENGTH))).not.toBeNull();
    expect(commentDraftToSend("x".repeat(NODE_COMMENT_MAX_LENGTH + 1))).toBeNull();
  });

  test("the URL carries workspace, map and node, each encoded", () => {
    expect(nodeCommentsUrl("w-1")).toBe("/api/workspaces/w-1/node-comments");
    expect(nodeCommentsUrl("w-1", { filename: "Ordner/Plan & mehr.md", nodeId: "n_1" })).toBe("/api/workspaces/w-1/node-comments?file=Ordner%2FPlan%20%26%20mehr.md&node=n_1");
  });

  test("appending keeps time order and ignores a comment that is already listed", () => {
    const first = comment("1", "2026-12-22T10:00:00.000Z");
    const second = comment("2", "2026-12-22T11:00:00.000Z");
    expect(appendComment([second], first).map((item) => item.id)).toEqual(["1", "2"]);
    expect(appendComment([first, second], second)).toHaveLength(2);
  });
});
