import { describe, expect, test } from "bun:test";
import { handleCloseRequest, type CloseIntent } from "./close-request";

function setup(save: () => Promise<void>) {
  const calls: string[] = [];
  const run = (intent: CloseIntent) => handleCloseRequest(intent, {
    save: async () => { calls.push("save"); await save(); },
    answer: async (i, proceed) => { calls.push(`answer:${i}:${proceed}`); },
    onFailure: (message) => calls.push(`failure:${message}`),
  });
  return { calls, run };
}

describe("handleCloseRequest", () => {
  test("@t552 saves first and only then lets the window close", async () => {
    const { calls, run } = setup(async () => {});
    await run("close");
    expect(calls).toEqual(["save", "answer:close:true"]);
  });

  test("@t552 lets the app quit after a successful save", async () => {
    const { calls, run } = setup(async () => {});
    await run("quit");
    expect(calls).toEqual(["save", "answer:quit:true"]);
  });

  test("@t552 a failed save shows the failure and does not answer", async () => {
    const { calls, run } = setup(async () => { throw new Error("Datei konnte nicht gespeichert werden"); });
    await run("quit");
    expect(calls).toEqual(["save", "failure:Datei konnte nicht gespeichert werden"]);
  });
});
