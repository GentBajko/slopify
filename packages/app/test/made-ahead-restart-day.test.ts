import { expect, it, vi } from "vitest";
import { fakeTts } from "../src/adapters/fake/tts.js";
import type { TtsPort } from "../src/kernel/ports/tts.js";
import { setProjectPaused } from "../src/slices/admission/repo.js";
import { needsAttention } from "../src/slices/agents/attention.js";
import { changeCheckpoints } from "../src/slices/checkpoints/change.js";
import { recoverCheckpointWork } from "../src/slices/checkpoints/recovery.js";
import { continueHeldRun } from "../src/slices/rebuild/continue-held.js";
import { projectHolds } from "../src/slices/reviews/holds.js";
import { continueStopped } from "../src/slices/schedules/continue-stopped.js";
import { overlapSentence } from "../src/slices/schedules/held-back.js";
import { continuePrepared } from "../src/slices/schedules/prepare.js";
import { activeRun } from "../src/slices/schedules/repo.js";
import { current } from "./revision-rebuild.fake.js";
import { articleConfig, quiet, reviewedRun } from "./revision-reviews-stages.fake.js";

vi.mock("../src/adapters/alignment/index.js", () => {
  const mocked = {
    alignSubtitles: async (request: { readonly text: string }) =>
      request.text
        .split(/\s+/)
        .filter((word) => word !== "")
        .map((text, index) => ({ text, start: index + 0.5, end: index + 1.4 })),
  };
  return { ...mocked, alignSubtitlesWith: () => mocked.alignSubtitles };
});

// A video made ahead (`schedules/prepare.ts`): everything but the video is made and it waits at
// a Before Video hold, the schedule's own (`own`) or one the template had for the person. Its
// narration's review hears the video's word timing, so the Audio stage is still unfinished
// while it waits. A restart then holds every unfinished step (`recoverCheckpointWork`).
async function madeAheadThenRestart(own: boolean) {
  let spoken = 0;
  let release: () => void = () => undefined;
  const voicing = new Promise<void>((resolve) => {
    release = resolve;
  });
  const voice = fakeTts({ bytesFor: () => [quiet(10)] });
  const tts: TtsPort = {
    ...voice,
    synthesize: async (request) => {
      spoken += 1;
      await voicing;
      return voice.synthesize(request);
    },
  };
  const run = await reviewedRun({
    fail: () => undefined,
    tts,
    unsettled: true,
    config: (base) => ({
      ...articleConfig(base),
      sources: {
        ...articleConfig(base).sources,
        images: base.sources.images,
        audio: "generate",
        video: "generate",
      },
      audio: { provider: "openai-tts", model: "tts", voice: "first" },
      chunking: { mode: "whole" },
      motionStyle: "still",
    }),
    reviews: { retries: 0, stages: { narration: { mode: "flag" } } },
  });
  // The article is written and its narration is being voiced when the video's hold is set.
  await vi.waitFor(() => expect(spoken).toBe(1), { timeout: 20_000 });
  const held = changeCheckpoints(run.deps, {
    projectId: run.h.projectId,
    revisionId: current(run.deps, run.h.projectId).revision.id,
    stages: ["video"],
  });
  if (!held.ok) throw new Error(JSON.stringify(held));
  run.deps.db
    .prepare(
      "INSERT INTO prepared_videos(project_id,schedule_id,title,added_checkpoint,prepared_at) VALUES (?,'s1','Saved',?,'2026-09-10T00:00:00.000Z')",
    )
    .run(run.h.projectId, own ? 1 : 0);
  release();
  await run.settle();
  const { h, deps } = run;
  // An earlier run of the schedule took this project; it is unsettled until the video is made.
  deps.db
    .prepare(
      `INSERT INTO schedules(id,name,template_id,template_version,cadence_json,timezone,missed_policy,overlap_policy,items_json,status,version,creation_hash,next_run_at,created_at,updated_at)
       VALUES ('s1','Nightly','t1',1,'{"kind":"daily","time":"00:01"}','UTC','skip','skip','[]','active',1,'h','2026-09-13T00:01:00.000Z','2026-09-10T00:00:00.000Z','2026-09-10T00:00:00.000Z')`,
    )
    .run();
  deps.db.prepare("UPDATE projects SET title='Saved' WHERE id=?").run(h.projectId);
  const video = () =>
    current(deps, h.projectId).outputs.filter(
      (row) =>
        row.workKey === "export:video" &&
        row.output.role === "video" &&
        row.selected &&
        row.state === "ready",
    );
  expect(video()).toEqual([]);
  // What boot does before anything runs (`main.ts`).
  recoverCheckpointWork(deps.db);
  const holds = () => projectHolds(deps.db, { projectId: h.projectId });
  const day = () =>
    continuePrepared(
      { ...deps, continueRun: (projectId) => continueHeldRun(deps, projectId) },
      { projectId: h.projectId, release: own },
    );
  const runOfSchedule = () =>
    deps.db
      .prepare(
        "INSERT INTO schedule_runs(id,schedule_id,scheduled_for,status,project_ids_json,started_at,ended_at) VALUES ('r1','s1','2026-09-12T00:01:00.000Z','succeeded',?,'2026-09-12T00:01:00.000Z','2026-09-12T00:01:01.000Z')",
      )
      .run(JSON.stringify([h.projectId]));
  return { ...run, video, holds, day, runOfSchedule, spoken: () => spoken };
}

it("renders a made-ahead video a restart stopped on its day, without Continue the run, and the next run isn't skipped", {
  timeout: 60_000,
}, async () => {
  const { h, deps, settle, video, holds, day, runOfSchedule, spoken } =
    await madeAheadThenRestart(true);
  try {
    // The restart stopped it short of its day's hold: before the fix, nothing but Continue the
    // run moved it on, and its day left it Stopped.
    expect(holds().stopped).toEqual(new Set([h.projectId]));
    // Its day takes it: the video renders with nobody pressing anything.
    runOfSchedule();
    expect(await day()).toBeUndefined();
    await settle();
    expect(video()).toHaveLength(1);
    expect(holds().stopped).toEqual(new Set());
    expect(
      needsAttention({ ...deps, log: { write: () => undefined } }, new Date()).map(
        (entry) => entry.kind,
      ),
    ).not.toContain("stopped-run");
    // The narration was voiced once: the day voiced nothing again.
    expect(spoken()).toBe(1);
    // The video is made, so the schedule's next run goes ahead.
    expect(activeRun(deps.db, "s1", new Date().toISOString())).toBe(false);
  } finally {
    h.close();
  }
});

it("leaves a made-ahead run a person paused alone on its day, and the skipped run says why", {
  timeout: 60_000,
}, async () => {
  const { h, deps, settle, video, holds, day, runOfSchedule } = await madeAheadThenRestart(true);
  try {
    setProjectPaused(deps.db, h.projectId, true, new Date().toISOString());
    runOfSchedule();
    expect(await day()).toBeUndefined();
    await settle();
    expect(video()).toEqual([]);
    expect(holds().prepared.has(h.projectId)).toBe(false);
    expect(activeRun(deps.db, "s1", new Date().toISOString())).toBe(true);
    expect(overlapSentence(deps.db, "s1")).toBe(
      "Skipped because the video of an earlier run, “Saved”, is paused. Open it in Projects and press Continue the run; this schedule's runs go ahead again once it finishes.",
    );
    const paused = needsAttention({ ...deps, log: { write: () => undefined } }, new Date()).find(
      (entry) => entry.kind === "paused-run",
    );
    expect(paused?.reason).toContain(
      "Until this video finishes, the schedule “Nightly” skips its runs.",
    );
  } finally {
    h.close();
  }
});

it("never renders past the person's own Before Video checkpoint on its day", {
  timeout: 60_000,
}, async () => {
  const { h, deps, settle, video, holds, day, runOfSchedule, spoken } =
    await madeAheadThenRestart(false);
  try {
    runOfSchedule();
    expect(await day()).toBeUndefined();
    await settle();
    // The steps the restart held go on, but the video waits for the person's approval.
    expect(video()).toEqual([]);
    expect(spoken()).toBe(1);
    // The steps the restart held were let go again; the checkpoint still holds the video.
    expect(
      deps.db
        .prepare(
          "SELECT c.state FROM review_checkpoints c JOIN project_heads hh ON hh.revision_id=c.revision_id WHERE c.project_id=?",
        )
        .all(h.projectId),
    ).toEqual([{ state: "held" }]);
    expect(holds().stopped).toEqual(new Set());
    expect(overlapSentence(deps.db, "s1")).toBe(
      "Skipped because the video of an earlier run, “Saved”, waits for your review before its video step. Open it in Projects and approve it; this schedule's runs go ahead again once it finishes.",
    );
  } finally {
    h.close();
  }
});

// A paid step on the video that nobody admitted, as settings saved on it and never started
// leave one: here the narration's review, no longer reserved on the version. The day doesn't
// start it; the run says why and what to press.
it("never starts paid work nobody started on its day, and says so", {
  timeout: 60_000,
}, async () => {
  const { h, deps, settle, video, holds, day, runOfSchedule, spoken, asked } =
    await madeAheadThenRestart(true);
  try {
    deps.db
      .prepare(
        "DELETE FROM revision_work_reservations WHERE revision_id=? AND work_key='review:narration'",
      )
      .run(current(deps, h.projectId).revision.id);
    const calls = asked.length;
    runOfSchedule();
    expect(await day()).toMatch(
      /^This run took the video made ahead but didn't continue it, because settings saved on it since need new paid steps that were never started \(1\)\. Open it in Projects and press Continue the run\.$/,
    );
    await settle();
    expect(video()).toEqual([]);
    expect(spoken()).toBe(1);
    expect(asked.length).toBe(calls);
    expect(holds().stopped).toEqual(new Set([h.projectId]));
  } finally {
    h.close();
  }
});

// A restart no longer leaves a schedule's videos Stopped until someone presses Continue the run
// or their day comes: once Slopify is back, each one a restart stopped goes on as Continue the
// run would take it on (`continueStopped`), with the same limits as the day.
it("after a restart, a made-ahead video goes back to waiting for its day without Continue the run", {
  timeout: 60_000,
}, async () => {
  const { h, deps, settle, video, holds, spoken } = await madeAheadThenRestart(true);
  try {
    expect(holds().stopped).toEqual(new Set([h.projectId]));
    const continued = await continueStopped({
      ...deps,
      continueRun: (projectId) => continueHeldRun(deps, projectId),
    });
    expect(continued).toEqual([h.projectId]);
    await settle();
    expect(holds().stopped).toEqual(new Set());
    expect(holds().prepared.has(h.projectId)).toBe(true);
    // Its day hasn't come: the video waits, and nothing was voiced again.
    expect(video()).toEqual([]);
    expect(spoken()).toBe(1);
  } finally {
    h.close();
  }
});

it("after a restart, a video its schedule already took goes on and the next run isn't skipped", {
  timeout: 60_000,
}, async () => {
  const { h, deps, settle, video, holds, runOfSchedule } = await madeAheadThenRestart(true);
  try {
    // Its day took it before the restart: the run owns it and its own hold is gone.
    runOfSchedule();
    deps.db.prepare("DELETE FROM prepared_videos WHERE project_id=?").run(h.projectId);
    const head = current(deps, h.projectId).revision.id;
    changeCheckpoints(deps, { projectId: h.projectId, revisionId: head, stages: [] });
    expect(holds().stopped).toEqual(new Set([h.projectId]));
    await continueStopped({
      ...deps,
      continueRun: (projectId) => continueHeldRun(deps, projectId),
    });
    await settle();
    expect(video()).toHaveLength(1);
    expect(activeRun(deps.db, "s1", new Date().toISOString())).toBe(false);
  } finally {
    h.close();
  }
});

it("after a restart, leaves a paused made-ahead video alone", { timeout: 60_000 }, async () => {
  const { h, deps } = await madeAheadThenRestart(true);
  try {
    setProjectPaused(deps.db, h.projectId, true, new Date().toISOString());
    const continued = await continueStopped({
      ...deps,
      continueRun: (projectId) => continueHeldRun(deps, projectId),
    });
    expect(continued).toEqual([]);
    // What the restart held stays held: only the person's Continue the run lifts a Pause.
    expect(
      deps.db
        .prepare(
          "SELECT COUNT(*) AS n FROM revision_work WHERE project_id=? AND state='pending' AND dispatch_state='held'",
        )
        .get(h.projectId),
    ).not.toEqual({ n: 0 });
  } finally {
    h.close();
  }
});

// A step running when Slopify stopped is marked failed, "interrupted" (`markInterruptedStages`),
// and its work is held: the run read Failed after every restart until someone pressed Try again.
// Once Slopify is back, a schedule's video failed only that way goes on like any it stopped.
it("after a restart, a made-ahead video whose step was interrupted goes on instead of reading Failed", {
  timeout: 60_000,
}, async () => {
  const { h, deps, settle, holds } = await madeAheadThenRestart(true);
  try {
    deps.db
      .prepare(
        "UPDATE stages SET state='failed', failure_reason='interrupted', finished_at='2026-09-12T00:00:00.000Z' WHERE project_id=? AND kind='audio'",
      )
      .run(h.projectId);
    const continued = await continueStopped({
      ...deps,
      continueRun: (projectId) => continueHeldRun(deps, projectId),
    });
    expect(continued).toEqual([h.projectId]);
    await settle();
    expect(
      deps.db
        .prepare("SELECT state FROM stages WHERE project_id=? AND kind='audio'")
        .get(h.projectId),
    ).not.toEqual({ state: "failed" });
    expect(holds().stopped).toEqual(new Set());
  } finally {
    h.close();
  }
});
