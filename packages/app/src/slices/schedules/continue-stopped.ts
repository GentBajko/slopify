import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { errorText } from "../../kernel/errors.js";
import { projectHolds } from "../reviews/holds.js";
import type { ScheduleDeps } from "./model.js";
import { projectIsActive } from "./repo.js";

// The videos a schedule owns: made ahead for a day still to come, or taken by a run whose
// videos aren't all finished. Oldest first. A deleted schedule owns nothing.
function scheduledProjects(db: DatabaseSync): readonly string[] {
  const ids = db
    .prepare(
      `SELECT p.project_id AS id FROM prepared_videos p
       JOIN schedules s ON s.id=p.schedule_id AND s.deleted_at IS NULL
       UNION
       SELECT admitted.value AS id FROM schedule_runs r, json_each(r.project_ids_json) AS admitted
       JOIN schedules s ON s.id=r.schedule_id AND s.deleted_at IS NULL
       WHERE r.projects_settled_at IS NULL AND r.status!='running'`,
    )
    .all()
    .map((row) => z.string().parse(row.id));
  return [...new Set(ids)].filter((id) => projectIsActive(db, id));
}

// A restart stops every run that was going (`recoverWork`), and a schedule's videos then read
// Stopped until someone presses Continue the run: a made-ahead video until its day, and one its
// day already took never finishes, so the schedule skips its next runs. A schedule runs without
// anyone watching, so once Slopify is back each of its videos a restart stopped goes on as
// Continue the run would take it on (`continueHeldRun`): never past a Pause or a person's
// checkpoint, and never a paid step nobody started. Returns the projects it continued.
export async function continueStopped(
  deps: Pick<ScheduleDeps, "db" | "log" | "continueRun">,
): Promise<readonly string[]> {
  const { continueRun } = deps;
  if (continueRun === undefined) return [];
  const continued: string[] = [];
  for (const projectId of scheduledProjects(deps.db)) {
    if (!projectHolds(deps.db, { projectId }).stopped.has(projectId)) continue;
    try {
      const outcome = await continueRun(projectId);
      if (outcome.kind === "continued") continued.push(projectId);
      else if (outcome.kind === "refused")
        deps.log.write("warn", "schedule.continue", { projectId, detail: outcome.sentence });
    } catch (error) {
      deps.log.write("error", "schedule.continue", { projectId, detail: errorText(error) });
    }
  }
  return continued;
}
