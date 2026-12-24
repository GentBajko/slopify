import type { ServerType } from "@hono/node-server";
import { drainMutationsWithDeadline } from "./edge/http/mutations.js";
import { causedBy } from "./kernel/errors.js";
import type { Log } from "./kernel/log.js";

const mutationDrainTimeoutMs = 5_000;
// ceiling: removing the serve handler is two quick tailscale calls; a hung Tailscale must not
// hold the shutdown, and the next start removes or replaces what is left.
const remoteAccessStopMs = 5_000;

// ceiling: an image call usually answers within a minute; shutdown waits no longer than this
// for one already sent, and the next start marks a step still making as stopped.
const designIdleMs = 60_000;

function withDeadline(work: Promise<void>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    void work.finally(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function beginServerClose(server: ServerType): {
  readonly closed: Promise<void>;
  readonly terminate: () => void;
} {
  // An SSE response never ends by itself, and close() waits for every open connection,
  // so admitted mutations drain first and then the remaining sockets are terminated.
  const closed = new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error === undefined || error === null) {
        resolve();
        return;
      }
      reject(error);
    });
  });
  return {
    closed,
    terminate: () => {
      if ("closeAllConnections" in server) server.closeAllConnections();
    },
  };
}

export interface ShutdownDeps {
  readonly log: Log;
  readonly server: ServerType;
  // Everything that only has to be told: nothing new starts after this.
  readonly stopFirst: () => void;
  // Requests already admitted keep the database until their response settles.
  readonly mutations: () => Promise<void>;
  readonly drains: readonly (() => Promise<unknown>)[];
  readonly stopActivation: () => void;
  readonly stopRemoteAccess: () => Promise<void>;
  readonly stopSoon: () => void;
  readonly stopAssistant: () => Promise<unknown>;
  readonly designsIdle: () => Promise<void>;
  readonly stopRuns: () => Promise<void>;
  readonly last: () => Promise<unknown>;
  // The database and the instance lock: nothing may use either afterwards.
  readonly release: () => void;
}

// Stops the server, once however often it is asked: no new work first, then what is under way
// is waited for or ended, each within its limit, and the database closes last.
export function createShutdown(deps: ShutdownDeps): () => Promise<void> {
  const { log } = deps;
  const stop = async (): Promise<void> => {
    deps.stopFirst();
    const mutationDrain = deps.mutations();
    const drains = deps.drains.map((drain) => drain());
    const serverClose = beginServerClose(deps.server);
    deps.stopActivation();
    // Slopify's serve handler goes with it, so no proxy points at a port another program
    // could take while Slopify is stopped; the next start puts it back.
    const remoteDrain = withDeadline(
      deps.stopRemoteAccess().catch((error: unknown) => {
        log.write("warn", "remote-access.stop", { detail: causedBy(error) });
      }),
      remoteAccessStopMs,
    );
    deps.stopSoon();
    try {
      // Admission closes before the listener. Requests already admitted keep the
      // database until their response settles; anything racing shutdown receives 503.
      await drainMutationsWithDeadline(
        mutationDrain,
        serverClose.terminate,
        mutationDrainTimeoutMs,
      );
      for (const drain of drains) await drain;
      await remoteDrain;
      // An assistant turn left running would keep spending the person's plan.
      await deps.stopAssistant();
      // A picture call already sent is paid for: let it land rather than lose it.
      await withDeadline(deps.designsIdle(), designIdleMs);
      await deps.stopRuns();
    } finally {
      serverClose.terminate();
      try {
        await serverClose.closed;
      } finally {
        // The collector's pending timer is cancelled rather than awaited: a shutdown must not
        // wait on it. A flush already in flight may land after the database closes and fail to
        // mark its batch delivered, which costs one re-send that the collector deduplicates by
        // event id.
        await deps.last();
        log.write("info", "shutdown");
        deps.release();
      }
    }
  };
  let stopping: Promise<void> | undefined;
  return () => {
    stopping ??= stop();
    return stopping;
  };
}
