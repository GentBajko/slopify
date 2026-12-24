export const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

// Looks every `everyMs` until `look` finds something, for up to `ms`.
export async function lookUntil<T>(
  look: () => T | null | undefined,
  ms: number,
  everyMs: number,
  wait: (ms: number) => Promise<void> = sleep,
): Promise<T | null> {
  for (let waited = 0; ; waited += everyMs) {
    const found = look();
    if (found !== null && found !== undefined) return found;
    if (waited >= ms) return null;
    await wait(everyMs);
  }
}
