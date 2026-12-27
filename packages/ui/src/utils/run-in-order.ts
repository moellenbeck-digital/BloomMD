/**
 * Runs asynchronous tasks one after the other, in the order they were started, whatever the
 * outcome of the earlier ones. A task that fails does not stop the next; its caller sees the error.
 * When nothing is running, a task starts at once, within the call, not in a later tick.
 *
 * Renaming a note is a chain of server calls. Two renames in a row must not interleave: the second
 * would address the note by its old name and its title could be rolled back to the first (#1249).
 */
export function createRunInOrder(): <T>(task: () => Promise<T>) => Promise<T> {
  let last: Promise<void> | null = null;
  return <T,>(task: () => Promise<T>): Promise<T> => {
    let result: Promise<T>;
    if (last === null) {
      try {
        result = Promise.resolve(task());
      } catch (error) {
        result = Promise.reject(error);
      }
    } else {
      result = last.then(task);
    }
    const mine: Promise<void> = result.then(
      () => undefined,
      () => undefined,
    ).then(() => {
      if (last === mine) last = null;
    });
    last = mine;
    return result;
  };
}
