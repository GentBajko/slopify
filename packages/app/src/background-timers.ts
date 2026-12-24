import type { DatabaseSync } from "node:sqlite";
import type { Hub } from "./edge/events/hub.js";
import type { Clock } from "./kernel/clock.js";
import { causedBy } from "./kernel/errors.js";
import type { Log } from "./kernel/log.js";
import { paced } from "./kernel/paced.js";
import type { Paths } from "./kernel/paths.js";
import type { Runner } from "./kernel/runner/index.js";
import type { BackupService } from "./slices/backups/service.js";
import { pumpQueue } from "./slices/batch/index.js";
import { wakeRetries } from "./slices/rebuild/retry.js";
import { releaseDueReviews } from "./slices/reviews/external-release.js";
import { readSetting } from "./slices/settings/repo.js";
import { arrangeChanged } from "./slices/storage/arrange.js";
import { filesMoveKey } from "./slices/storage/files-location.js";
import type { ProjectPlaces } from "./slices/storage/places.js";
import { createTrashPurge } from "./slices/trash/service.js";

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;

export interface BackgroundDeps {
  readonly db: DatabaseSync;
  readonly paths: Paths;
  readonly places: ProjectPlaces;
  readonly clock: Clock;
  readonly log: Log;
  readonly hub: Pick<Hub, "emit">;
  readonly runner: Runner;
  // Undefined while an update installs or the server stops: nothing may change then.
  readonly beginMutation: () => (() => void) | undefined;
  readonly tickSchedules: () => Promise<void>;
  readonly tickBackups: BackupService["tick"];
  // The model catalogue and the model checks (`model-checks.ts`).
  readonly models: { readonly start: () => void; readonly tick: () => void };
  // Folders are renamed only by a version that is committed.
  readonly arrangeAllowed: () => boolean;
}

// What the server does on its own while it runs. Everything a restart left waiting is a row in
// the database, so each first look picks up where the last run stopped.
export function startBackgroundTimers(deps: BackgroundDeps): { readonly stop: () => void } {
  const { db, paths, clock, log, runner } = deps;
  const failed =
    (event: string) =>
    (error: unknown): void =>
      log.write("error", event, { detail: causedBy(error) });
  // `work` while changes are allowed; a failure is logged and the next tick tries again.
  const guarded = (work: () => void, report: (error: unknown) => void): void => {
    const release = deps.beginMutation();
    if (!release) return;
    try {
      work();
    } catch (error) {
      report(error);
    } finally {
      release();
    }
  };

  // An agent's review past its two hours passes without review; the deadline is a row, so
  // the ones a restart left waiting are settled here first.
  const releaseReviews = (): void => {
    try {
      releaseDueReviews({
        db,
        now: () => clock.now(),
        emit: deps.hub.emit,
        tick: runner.tick,
        log,
      });
    } catch (error) {
      failed("review.deadline")(error);
    }
  };
  releaseReviews();

  const advanceQueue = (): void =>
    guarded(
      () => pumpQueue(db, runner),
      () => log.write("error", "batch.queue", { detail: "The batch queue could not advance." }),
    );
  // A step waiting out a rate limit or a timeout runs again once its wait is over.
  const retrySteps = (): void =>
    guarded(() => {
      wakeRetries(db, clock, runner);
      releaseReviews();
    }, failed("stage.retry"));
  void deps.tickSchedules();

  deps.models.start();

  // Settings → Trash keeps deleted items 30 days; once a day (looked at hourly, and once at
  // start) whatever is older goes for good, a project's folder with it.
  const trash = createTrashPurge({ db, paths, clock, log, hasInflight: runner.hasInflight });
  const purgeTrash = (): void => guarded(() => void trash.tick(), failed("trash.purge"));
  purgeTrash();

  // Each project whose title, version or files changed is arranged into its readable folder
  // (`slices/storage/arrange.ts`) once nothing of it runs: a quarter second of it at a time,
  // so the server keeps answering, and never while files move or an update installs. Looking for
  // changes reads every project, which takes seconds on a large library, so it is paced.
  const arrange = paced(() => {
    if (!deps.arrangeAllowed() || readSetting(db, filesMoveKey) !== undefined) return;
    guarded(
      () => void arrangeChanged({ db, paths, places: deps.places, now: () => clock.now() }, 250),
      failed("storage.arrange"),
    );
  });

  const timers = [
    setInterval(advanceQueue, 1000),
    setInterval(() => void deps.tickSchedules(), 15_000),
    setInterval(retrySteps, 5_000),
    setInterval(deps.models.tick, hourMs),
    // Once a minute is plenty for a daily slot; the decision itself (slices/backups/schedule)
    // holds the first run back for a couple of minutes after a start.
    setInterval(() => void deps.tickBackups().catch(failed("backups.tick")), minuteMs),
    setInterval(purgeTrash, hourMs),
    setInterval(arrange, 5_000),
  ];
  return {
    stop: () => {
      for (const timer of timers) clearInterval(timer);
    },
  };
}
