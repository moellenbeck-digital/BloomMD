/**
 * A simulated user types only once the note is editable (#861, input lock).
 * Without a lock (main) the input runs at once. Changes of the server or of the app are not wrapped.
 */
type Lockable = { isInputLocked?: () => boolean; inputReady?: Promise<string> };

export function whenEditable(provider: object | null, input: () => void): void {
  const { isInputLocked, inputReady } = provider as Lockable;
  if (!isInputLocked?.call(provider)) return input();
  // "closed": the note was closed before it became editable, nobody types any more.
  console.log("[861] verschoben");
  void inputReady!.then((reason) => {
    console.log(`[861] frei durch ${reason}`);
    if (reason !== "closed") input();
  });
}

export async function editable(provider: object): Promise<void> {
  if (!(provider as Lockable).isInputLocked?.()) return;
  console.log("[861] verschoben");
  console.log(`[861] frei durch ${await (provider as Lockable).inputReady}`);
}
