// Long loops over what an upload brings give the event loop a turn every few
// milliseconds, so the other requests don't wait for them.
const SLICE_MS = 10;

export function createYielder(): () => Promise<void> | undefined {
  let started = performance.now();
  return () => {
    if (performance.now() - started < SLICE_MS) return undefined;
    return new Promise<void>((resolve) =>
      setImmediate(() => {
        started = performance.now();
        resolve();
      }),
    );
  };
}
