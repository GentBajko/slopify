import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { projectPaused, stagesOf } from "../admission/repo.js";
import { projectHolds } from "../reviews/holds.js";
import { heldForItsDay } from "./prepare.js";
import { projectIsActive } from "./repo.js";

// A video of an earlier run still unfinished holds its schedule's next runs back: each is
// skipped while it is (`activeRun`). These say which video, and what moves it on.

export interface HeldBack {
  readonly scheduleId: string;
  readonly scheduleName: string;
  readonly projectId: string;
  readonly title: string;
}

const row = z.object({
  schedule_id: z.string(),
  name: z.string(),
  project_id: z.string(),
  title: z.string(),
});

// Oldest run first. A schedule deleted holds nothing back.
export function heldBack(db: DatabaseSync, scheduleId?: string): readonly HeldBack[] {
  const rows = db
    .prepare(
      `SELECT r.schedule_id, s.name, admitted.value AS project_id, p.title
       FROM schedule_runs r, json_each(r.project_ids_json) AS admitted
       JOIN schedules s ON s.id=r.schedule_id AND s.deleted_at IS NULL
       JOIN projects p ON p.id=admitted.value
       WHERE r.projects_settled_at IS NULL AND r.status!='running'
         AND (?1 IS NULL OR r.schedule_id=?1)
       ORDER BY r.scheduled_for, r.started_at, r.id`,
    )
    .all(scheduleId ?? null)
    .map((value) => row.parse(value));
  return rows
    .filter((one) => projectIsActive(db, one.project_id))
    .map((one) => ({
      scheduleId: one.schedule_id,
      scheduleName: one.name,
      projectId: one.project_id,
      title: one.title,
    }));
}

const generic = "Skipped because the previous run of this schedule was still going.";

// Why a run was skipped for overlap, naming the earlier run's video when nothing but the
// person moves it on: what stops it, and the button that fixes it.
export function overlapSentence(db: DatabaseSync, scheduleId: string): string {
  const first = heldBack(db, scheduleId)[0];
  if (first === undefined) return generic;
  const video = `the video of an earlier run, “${first.title}”,`;
  const after = "; this schedule's runs go ahead again once it finishes.";
  if (projectPaused(db, first.projectId))
    return `Skipped because ${video} is paused. Open it in Projects and press Continue the run${after}`;
  const failed = stagesOf(db, first.projectId).find((stage) => stage.state === "failed");
  if (failed !== undefined)
    return `Skipped because ${video} has a failed ${failed.kind} step. Open it in Projects and press Try again on that step${after}`;
  const holds = projectHolds(db, { projectId: first.projectId });
  if (holds.stopped.has(first.projectId))
    return `Skipped because ${video} stopped before it finished, as a restart leaves a run. Open it in Projects and press Continue the run${after}`;
  // Any checkpoint of the person's left to approve, reached or not: the video can't be made
  // until it is (one whose inputs are still being made holds nothing yet, `holds.ts`).
  const review = db
    .prepare(
      `SELECT c.stage FROM review_checkpoints c
       JOIN project_heads h ON h.project_id=c.project_id AND h.revision_id=c.revision_id
       WHERE c.project_id=? AND c.state IN ('held','pending-review') AND c.approved_at IS NULL
         AND NOT (c.stage='video' AND ${heldForItsDay("c")})
       ORDER BY c.created_at LIMIT 1`,
    )
    .get(first.projectId);
  if (typeof review?.stage === "string")
    return `Skipped because ${video} waits for your review before its ${review.stage} step. Open it in Projects and approve it${after}`;
  return generic;
}
