import type { Context } from "hono";
import { z } from "zod";
import { derive } from "../../kernel/runner/graph.js";
import { listProjectHeads } from "../../slices/admission/heads.js";
import { stageStandingsByProject } from "../../slices/admission/repo.js";
import { isSampleProject, sampleProjectIds } from "../../slices/onboarding/sample.js";
import { scheduleById, scheduleRunOfProject } from "../../slices/schedules/repo.js";
import { uploadPack, videoMade } from "../../slices/studio/pack.js";
import { readPlan, weekdayIn } from "../../slices/studio/plan.js";
import { type PlanWho, planReleases } from "../../slices/studio/releases.js";
import { videoOf } from "../../slices/studio/videos.js";
import { setAsideProjects, uploadedProjects } from "../../slices/uploads/repo.js";
import type { AppDeps } from "./app.js";
import { idString } from "./ids.js";
import { problem } from "./problem.js";

export const projectParam = z.object({ projectId: idString });
export const shortField = z.number().int().min(1).max(99).nullable().optional();
export const queueItemBody = z.object({
  projectId: idString,
  short: shortField,
});

export type ReleasePlanner = ReturnType<typeof releasePlanner>;

// What the Slopify page's Studio routes and the extension's both ask of the posting plan.
export function releasePlanner(deps: AppDeps) {
  // The bundled samples are read-only and never go to YouTube, so nothing here writes a
  // release, a link, a pick or a fill for one, as the project routes refuse its writes
  // (`app.ts`). Reading them stays open: the sample's page shows what a finished video offers.
  const sampleRefused = (c: Context, ...projectIds: readonly string[]): Response | undefined =>
    projectIds.some((one) => isSampleProject(deps.db, one))
      ? problem(c, {
          status: 409,
          detail:
            "This is a sample project, which is read-only: it isn't on YouTube and can't be. Press Make my own copy at the top of its page to post your own.",
          extensions: { reason: "sample-read-only" },
        })
      : undefined;

  // A project's place in the plan: its series, and the schedule and run day that made it.
  const whoOf = (projectId: string, series: string): PlanWho => {
    const run = scheduleRunOfProject(deps.db, projectId);
    if (run === undefined) return { series };
    const schedule = scheduleById(deps.db, run.scheduleId);
    return {
      series,
      schedule: run.scheduleId,
      runDay: weekdayIn(schedule?.timezone ?? "UTC", new Date(run.scheduledFor)),
    };
  };
  // A project ready to upload gets its release times from the posting plan when its upload is
  // prepared (`releases.ts`).
  // A long video already on YouTube keeps when it went up; its shorts still get times.
  // A sample never gets a time: it isn't going to YouTube.
  const planned = (projectId: string, plan = readPlan(deps.db)): void => {
    if (isSampleProject(deps.db, projectId)) return;
    const long = videoOf(deps.db, projectId, null);
    const out = long?.uploadState === "done" ? long.recordedAt : undefined;
    // Known before its pack is built, which reads every file the project made.
    if (out === undefined && !videoMade(deps.db, projectId)) return;
    const result = uploadPack(deps, projectId);
    if (!result.ok || (out === undefined && result.pack.items[0]?.video == null)) return;
    planReleases(
      deps.db,
      plan,
      {
        id: projectId,
        ...whoOf(projectId, result.pack.series),
        shorts: result.pack.items.filter((item) => item.kind === "short").length,
        ...(out === undefined ? {} : { longOut: out }),
      },
      deps.clock.now(),
    );
  };
  // Finished projects not marked uploaded: the popup's list and the calendar's candidates. The
  // samples are never among them.
  const finishedProjects = () => {
    const uploads = uploadedProjects(deps.db);
    const aside = setAsideProjects(deps.db);
    const samples = new Set(Object.values(sampleProjectIds(deps.db)));
    const standings = stageStandingsByProject(deps.db);
    return listProjectHeads(deps.db).filter((project) => {
      if (uploads.has(project.id) || samples.has(project.id)) return false;
      const state = derive(standings.get(project.id) ?? [], project.paused === true);
      return (
        state === "done" || state === "partial" || (state === "pending" && aside.has(project.id))
      );
    });
  };
  return { sampleRefused, whoOf, planned, finishedProjects };
}
