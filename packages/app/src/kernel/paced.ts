// Periodic work that blocks the server's one thread, held to about 1% of its time: after each
// pass it is skipped for a hundred times as long as that pass took. Quick work runs on every
// tick; the same work on a very large library runs every few minutes instead.
export function paced(work: () => void, now: () => number = () => performance.now()): () => void {
  let restsUntil = Number.NEGATIVE_INFINITY;
  return () => {
    const started = now();
    if (started < restsUntil) return;
    try {
      work();
    } finally {
      const ended = now();
      restsUntil = ended + (ended - started) * 100;
    }
  };
}
