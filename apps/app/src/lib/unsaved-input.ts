/** The parts of the editor state that decide whether leaving the page would drop input. */
export interface LeaveState {
  readOnly: boolean;
  syncStatus: string;
  /** Edits are held in the device's offline queue and survive a reload. */
  offlinePending: boolean;
  editRevision: number;
  savedRevision: number;
}

/** True while input is neither saved, held by a connected session, nor queued on this device. */
export function hasUnprotectedInput(state: LeaveState): boolean {
  if (state.readOnly || state.syncStatus === "connected" || state.offlinePending) return false;
  return state.editRevision > state.savedRevision;
}
