import { randomUUID } from "node:crypto";
import { pendingAdmitted } from "../admission/admitted-work.js";
import { projectPaused, stagesOf } from "../admission/repo.js";
import { currentRevisionId } from "../revisions/repo.js";
import { getRevisionView } from "../revisions/view.js";
import { planPreview } from "./preview-plan.js";
import { retainedPreviewPlan } from "./preview-retained.js";
import { recoverProject } from "./recovery.js";
import { resumeSelection } from "./recovery-selection.js";
import type { RebuildDeps } from "./service.js";

// What a schedule's day did with a made-ahead run a restart had stopped (`continueHeldRun`).
export type HeldRunOutcome =
  | { readonly kind: "continued" }
  // Nothing a restart held, or a person's Pause, which only Continue the run lifts.
  | { readonly kind: "untouched" }
  // It stays Stopped; the sentence says why and which button moves it on.
  | { readonly kind: "refused"; readonly sentence: string };

const fix = "Open it in Projects and press Continue the run.";

// The scheduled day is the go-ahead for a video made ahead, so a run a restart stopped goes on
// as Continue the run would take it on: the steps a restart held on its current version are let
// go again. Only steps already admitted go on. A step that costs money and was never admitted
// (an edit saved on it and never started) waits for the person, so the day spends nothing they
// didn't start. A Pause is left alone, and a person's checkpoint still holds what it holds.
export async function continueHeldRun(
  deps: RebuildDeps,
  projectId: string,
): Promise<HeldRunOutcome> {
  const head = currentRevisionId(deps.db, projectId);
  if (head === undefined || projectPaused(deps.db, projectId)) return { kind: "untouched" };
  const held = deps.db
    .prepare(
      `SELECT 1 FROM revision_work w WHERE w.project_id=? AND w.dispatch_state='held' AND ${pendingAdmitted("w")}
         AND NOT EXISTS (SELECT 1 FROM external_reviews e WHERE e.work_id=w.id AND e.state='waiting')
       LIMIT 1`,
    )
    .get(projectId);
  if (held === undefined) return { kind: "untouched" };
  const view = getRevisionView(deps, projectId, head);
  if (view === undefined) return { kind: "untouched" };
  const catalogue = deps.catalogue.read();
  const selection = resumeSelection(
    retainedPreviewPlan(deps, view, catalogue),
    stagesOf(deps.db, projectId),
  );
  const planned = planPreview(deps, view, catalogue, selection, deps.ids.next());
  if (!planned.ok)
    return {
      kind: "refused",
      sentence: `This run took the video made ahead but couldn't continue it, because what is left to make couldn't be worked out. ${fix}`,
    };
  const { execution } = planned.value;
  const reused = new Set(
    execution.dispositions.filter((row) => row.disposition === "reuse").map((row) => row.key),
  );
  // Admitted already: reserved on this version under the same starting point and not finished,
  // which is the step admission lets go again rather than makes anew (`admission-repo.ts`).
  const admitted = (key: string, fingerprint: string) =>
    deps.db
      .prepare(
        `SELECT 1 FROM revision_work_reservations r JOIN revision_work w ON w.id=r.work_id
         WHERE r.revision_id=? AND r.work_key=? AND r.fingerprint=? AND w.state!='done'
           AND w.recipe_context IS NOT NULL`,
      )
      .get(head, key, fingerprint) !== undefined;
  const unstarted = execution.recipes.filter(
    (recipe) =>
      recipe.kind === "provider" &&
      !reused.has(recipe.key) &&
      !admitted(recipe.key, recipe.fingerprint),
  );
  if (unstarted.length > 0)
    return {
      kind: "refused",
      sentence: `This run took the video made ahead but didn't continue it, because settings saved on it since need new paid steps that were never started (${String(unstarted.length)}). ${fix}`,
    };
  const result = await recoverProject(deps, projectId, {
    baseRevisionId: head,
    idempotencyKey: randomUUID(),
    action: { kind: "resume" },
  });
  if (result.ok) return { kind: "continued" };
  const detail =
    result.reason === "readiness" && result.fields !== undefined && result.fields.length > 0
      ? result.fields.map((field) => field.message).join(" ")
      : `Slopify refused to continue it (${result.reason}).`;
  return {
    kind: "refused",
    sentence: `This run took the video made ahead but couldn't continue it. ${detail} ${fix}`,
  };
}
