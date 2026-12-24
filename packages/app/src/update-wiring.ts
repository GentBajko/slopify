import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { dockerActivationCommitted } from "./edge/docker-install/activation.js";
import type { Log } from "./kernel/log.js";
import type { Paths } from "./kernel/paths.js";
import { reconcileStorage } from "./slices/storage/reconcile.js";
import { launchUpdate } from "./updater/install.js";
import type { AppUpdater } from "./updater/model.js";
import { npmCommand, updateCommitted } from "./updater/plan.js";
import { publishedVersion } from "./updater/registry.js";
import { createUpdater } from "./updater/service.js";
import { workInProgress } from "./updater/work-in-progress.js";

export interface UpdateWiring {
  readonly db: DatabaseSync;
  readonly paths: Paths;
  readonly log: Log;
  readonly version: string;
  readonly host: string;
  // Read when an install starts, by which time the server is listening.
  readonly port: () => number;
  // Set when this start is an update on trial: the version before it can still come back.
  readonly candidate:
    | {
        readonly token: string;
        readonly pending: boolean;
        readonly dockerState: string | undefined;
        readonly settled: () => void;
      }
    | undefined;
  readonly hasInflight: (projectId: string) => boolean;
  // What an update waits for that only lives in memory.
  readonly liveWork: () => string | undefined;
  readonly shutdown: () => Promise<void>;
}

const oldEntry = fileURLToPath(new URL("./edge/cli.js", import.meta.url));
const workerEntry = fileURLToPath(new URL("./edge/update-worker.js", import.meta.url));

export async function wireUpdater(deps: UpdateWiring): Promise<AppUpdater> {
  const { db, paths, log, version, candidate } = deps;
  const npm = await npmCommand().catch(() => {
    log.write("warn", "update", {
      detail: "npm is unavailable; in-app installation is disabled.",
    });
    return undefined;
  });
  const updatesOff = () => process.env.SLOPIFY_DISABLE_UPDATES === "1";
  // An update never installs while a job is going (`updater/work-in-progress.ts`).
  const busyWith = () => workInProgress(db, deps.hasInflight, Date.now(), deps.liveWork);
  return createUpdater({
    ...(candidate === undefined
      ? {}
      : {
          candidate: {
            token: candidate.token,
            pending: candidate.pending,
            committed: () =>
              candidate.dockerState === undefined
                ? updateCommitted(paths.dataDir, version, candidate.token)
                : dockerActivationCommitted(candidate.dockerState, candidate.token),
            settle: () => {
              candidate.settled();
              try {
                const settled = reconcileStorage(db, paths);
                log.write("info", "update", {
                  detail: `activation storage reconciliation removed ${settled.orphanFiles} orphan files and ${settled.stagedFiles} staged files`,
                });
              } catch {
                // The pointer is already committed, so storage maintenance can no longer
                // safely reject or roll back this candidate. A normal restart retries it.
                log.write("error", "update", {
                  detail: "Storage reconciliation failed after update activation.",
                });
              }
            },
          },
        }),
    currentVersion: version,
    previousUpdateFailed: process.env.SLOPIFY_UPDATE_FAILED === "1",
    now: () => Date.now(),
    latest: () => (updatesOff() ? Promise.resolve(version) : publishedVersion(globalThis.fetch)),
    unsupported: () =>
      updatesOff()
        ? "Slopify in Docker is updated from the terminal: npx @gentbajko/slopify@latest update. It waits for running work, keeps a recovery copy of your data and puts the previous version back if the new one doesn't start."
        : !existsSync(oldEntry) || !existsSync(workerEntry)
          ? "Run Slopify from its installed package to use in-app updates."
          : npm === undefined
            ? "npm was not found, so in-app updates are off. Install Node.js with npm (https://nodejs.org), or update from the terminal: npx @gentbajko/slopify@latest"
            : undefined,
    busy: () => busyWith() !== undefined,
    busyWith,
    report: (message) => log.write("warn", "update", { detail: message }),
    install: async (next, restarting) => {
      if (npm === undefined) throw new Error("npm is unavailable.");
      await launchUpdate(
        workerEntry,
        {
          version: next,
          token: randomBytes(32).toString("hex"),
          previousVersion: version,
          oldEntry,
          dataDir: paths.dataDir,
          cwd: process.cwd(),
          host: deps.host,
          port: deps.port(),
          npm: { file: npm.file, args: [...npm.args] },
        },
        async () => {
          restarting();
          await deps.shutdown();
        },
      );
    },
  });
}
