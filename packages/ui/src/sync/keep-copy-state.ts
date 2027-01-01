import { create } from "zustand";
import type { KeepCopyOutcome } from "./keep-as-copy";

/** Apart from the action itself, so that the note store can write it without an import cycle (#1564). */

/** A queue on hold: nothing typed in this note reaches the device until it is released. */
export interface KeptQueue {
  yDoc: unknown;
  /** The last edit revision that is in a confirmed copy, the queue or the file. */
  copiedRevision: number;
}

export const useKeepCopyStore = create<{ running: boolean; filePath: string | null; outcome: KeepCopyOutcome | null; kept: KeptQueue | null }>(() => ({
  running: false,
  filePath: null,
  outcome: null,
  kept: null,
}));
