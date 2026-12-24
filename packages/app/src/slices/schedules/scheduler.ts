import { transact } from "../../kernel/db/tx.js";
import { plural } from "../../kernel/words.js";
import { reviewDraft } from "../play-drafts/review.js";
import { createDraft } from "../play-drafts/service.js";
import { startPlayDraft } from "../play-drafts/start.js";
import { nextOccurrence } from "./calendar.js";
import { continueStopped } from "./continue-stopped.js";
import { claimDesignRun } from "./design-run.js";
import { overlapSentence } from "./held-back.js";
import type { ClaimedScheduleRun, ScheduleDeps } from "./model.js";
import { missedGraceMs } from "./next-run.js";
import { continuePrepared, preparedProject, scheduledDocument, scheduledTitle } from "./prepare.js";
import {
  activeRun,
  dueSchedules,
  insertRun,
  recordRunDispatch,
  recordRunStartIdentity,
  recoverRunningRuns,
  scheduleById,
  scheduleRows,
  updateRun,
} from "./repo.js";
import type { ScheduleRun, ScheduleSummary } from "./schema.js";
import { generateTopics, generationDue, releaseTopicLeases } from "./topics.js";

export interface ScheduleRunner {
  readonly tick: (now?: Date) => Promise<void>;
  readonly recover: (now?: Date) => number;
  // Starts one generation now, ignoring the wait after a failure.
  readonly requestTopics: (scheduleId: string) => void;
  // Resolves once every topic generation started so far has finished. Tests and shutdown.
  readonly generated: () => Promise<void>;
  // Shutdown: abandons the LLM calls of topic generations still going.
  readonly stop: () => Promise<void>;
}

export function createScheduleRunner(deps: ScheduleDeps): ScheduleRunner {
  let ticking = false;
  // The first tick after Slopify starts continues the schedule's videos a restart stopped.
  let restarted = true;
  // ceiling: one entry per schedule generating now.
  const generations = new Set<Promise<unknown>>();
  const stopping = new AbortController();
  const generated = async (): Promise<void> => {
    while (generations.size > 0) await Promise.allSettled([...generations]);
  };
  // Topic generation can take minutes, so a tick starts it and moves on: another schedule's
  // run is never late because of it. The lease inside `generateTopics` is what keeps it to
  // one at a time per schedule.
  const start = (scheduleId: string, force: boolean): void => {
    if (stopping.signal.aborted) return;
    const running = generateTopics(deps, scheduleId, { signal: stopping.signal, force })
      .then((result) => {
        if (!result.ok && result.reason === "failed")
          deps.log.write("warn", "schedule.topics", { detail: result.message });
      })
      .catch(() => {
        deps.log.write("error", "schedule.topics", {
          detail: "Topic generation could not record its result.",
        });
      })
      .finally(() => {
        generations.delete(running);
      });
    generations.add(running);
  };
  const startGenerations = (now: Date): void => {
    for (const schedule of scheduleRows(deps.db))
      if (generationDue(schedule, now)) start(schedule.id, false);
  };
  return {
    generated,
    requestTopics: (scheduleId) => start(scheduleId, true),
    stop: async () => {
      stopping.abort();
      await generated();
    },
    tick: async (now = deps.clock.now()): Promise<void> => {
      if (ticking) return;
      ticking = true;
      try {
        recoverRunningRuns(
          deps.db,
          now.toISOString(),
          "The previous schedule tick could not record this run's result.",
        );
        startGenerations(now);
        if (restarted) {
          restarted = false;
          const continued = await continueStopped(deps);
          if (continued.length > 0)
            deps.log.write("info", "schedule.continue", {
              detail: `Continued ${String(continued.length)} scheduled video(s) a restart stopped.`,
            });
        }
        const due = dueSchedules(deps.db, now.toISOString());
        const claimed = due.flatMap((schedule) => claim(deps, schedule, now));
        const settled = await Promise.allSettled(claimed.map((entry) => execute(deps, entry)));
        const failed = settled.find(
          (result): result is PromiseRejectedResult => result.status === "rejected",
        );
        if (failed) throw failed.reason;
      } finally {
        ticking = false;
      }
    },
    recover: (now = deps.clock.now()): number => {
      releaseTopicLeases(deps);
      return recoverRunningRuns(deps.db, now.toISOString());
    },
  };
}

function claim(
  deps: ScheduleDeps,
  schedule: ScheduleSummary,
  now: Date,
): readonly [ClaimedScheduleRun] | readonly [] {
  if (schedule.nextRunAt === null) return [];
  // A design schedule's run makes its piece at once and never reaches `execute`.
  if (schedule.templateKind === "design") {
    claimDesignRun(deps, schedule, now);
    return [];
  }
  const scheduledFor = new Date(schedule.nextRunAt);
  const occurrence =
    schedule.missedPolicy === "skip" && now.valueOf() - scheduledFor.valueOf() > missedGraceMs;
  let next = nextOccurrence(
    schedule.cadence,
    schedule.timezone,
    new Date(scheduledFor.valueOf() + 1000),
  );
  while (next !== null && next <= now)
    next = nextOccurrence(schedule.cadence, schedule.timezone, new Date(next.valueOf() + 1000));
  const status = next === null ? "completed" : schedule.status;
  return transact(deps.db, () => {
    const current = scheduleById(deps.db, schedule.id);
    if (
      current === undefined ||
      current.version !== schedule.version ||
      current.nextRunAt !== schedule.nextRunAt ||
      current.status !== "active"
    )
      return [];
    const overlapping = activeRun(deps.db, schedule.id, now.toISOString());
    // A schedule that finds its own topics never runs the template without one.
    const noTopic =
      current.topicGeneration.mode !== "off" && current.items.length === 0
        ? noTopicReason(current)
        : null;
    // A template with no version marked ready (or saved before the studio) waits: the run is
    // skipped, nothing is spent and no topic is used.
    const notReady = noTopic === null ? (deps.notReady?.(current.templateId) ?? null) : null;
    const skip = occurrence || overlapping || noTopic !== null || notReady !== null;
    const run: ScheduleRun = {
      id: deps.uuid(),
      scheduleId: schedule.id,
      scheduledFor: scheduledFor.toISOString(),
      status: skip ? "skipped" : "running",
      requestId: null,
      projectIds: [],
      designIds: [],
      estimate: null,
      startedAt: now.toISOString(),
      endedAt: skip ? now.toISOString() : null,
      error: skip
        ? overlapping
          ? overlapSentence(deps.db, schedule.id)
          : occurrence
            ? "Skipped because Slopify was not running at the scheduled time."
            : (noTopic ?? notReady)
        : null,
    };
    if (!insertRun(deps.db, run)) return [];
    deps.db
      .prepare(
        "UPDATE schedules SET status=?,next_run_at=?,version=version+1,updated_at=? WHERE id=? AND version=?",
      )
      .run(status, next?.toISOString() ?? null, now.toISOString(), schedule.id, schedule.version);
    return skip ? [] : [{ run, schedule }];
  });
}

function noTopicReason(schedule: ScheduleSummary): string {
  const { held, error } = schedule.topics;
  if (held > 0)
    return `Skipped because no topic was approved: ${plural(held, "topic is", "topics are")} waiting for you. Approve them under Schedules → ${schedule.name} → Topics waiting.`;
  if (error !== null) return `Skipped because the topic queue was empty. ${error}`;
  return "Skipped because the topic queue was empty and new topics were still being generated. The next run uses the first one.";
}

async function execute(deps: ScheduleDeps, claimed: ClaimedScheduleRun): Promise<void> {
  let run = claimed.run;
  try {
    // The template as it is now, so an edit to it reaches the next run.
    const topic = claimed.schedule.items[0];
    const fresh = scheduledDocument(deps, claimed.schedule, topic);
    if (fresh === undefined) throw new ScheduleDispatchError("missing-template");
    // Prepared ahead (`prepare.ts`), or made by hand under the same title: continue it rather
    // than make the same video twice.
    const prepared = preparedProject(
      deps.db,
      claimed.schedule.id,
      scheduledTitle(fresh),
      topic !== undefined,
    );
    if (prepared !== undefined) {
      run = { ...run, projectIds: [prepared.projectId] };
      recordRunDispatch(deps.db, run, deps.clock.now().toISOString(), topic);
      const stuck = await continuePrepared(deps, prepared);
      updateRun(deps.db, {
        ...run,
        status: "succeeded",
        endedAt: deps.clock.now().toISOString(),
        ...(stuck === undefined ? {} : { error: stuck }),
      });
      return;
    }
    const draft = createDraft(deps, { id: deps.uuid(), document: fresh });
    if (!draft.ok) throw new ScheduleDispatchError("conflict");
    const review = await reviewDraft(deps, { id: draft.value.draft.id, baseVersion: 1 });
    if (!review.ok) throw new ScheduleDispatchError(review.reason);
    const high = review.value.estimates.reduce((sum, estimate) => sum + estimate.high, 0);
    if (
      claimed.schedule.spendLimitCents !== null &&
      (review.value.estimates.some((estimate) => estimate.unknown > 0) ||
        high * 100 > claimed.schedule.spendLimitCents)
    )
      throw new ScheduleDispatchError("spend-limit");
    run = {
      ...run,
      requestId: review.value.id,
      estimate: review.value.estimates,
    };
    recordRunStartIdentity(deps.db, run);
    const started = await startPlayDraft(deps, {
      draftId: draft.value.draft.id,
      baseVersion: 1,
      reviewId: review.value.id,
    });
    if (!started.ok) throw new ScheduleDispatchError(started.reason);
    run = {
      ...run,
      requestId: started.value.requestId,
      projectIds: started.value.projectIds,
    };
    recordRunDispatch(deps.db, run, deps.clock.now().toISOString(), topic);
    run = {
      ...run,
      status: "succeeded",
      endedAt: deps.clock.now().toISOString(),
    };
  } catch (error) {
    run = {
      ...run,
      status: "failed",
      endedAt: deps.clock.now().toISOString(),
      error: error instanceof ScheduleDispatchError ? error.reason : "The scheduled run failed.",
    };
  }
  updateRun(deps.db, run);
}

class ScheduleDispatchError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}
