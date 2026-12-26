import { z } from "zod";
import type { StageProgressEvent } from "../../kernel/events.js";
import type { StageState } from "../../kernel/pipeline.js";
import { stageKinds, stageStates } from "../../kernel/pipeline.js";
import { optionalDeps, type StageStanding, standingState } from "../../kernel/runner/graph.js";
import type { RunnerStage } from "../../kernel/runner/index.js";
import type { WorkRef } from "../../kernel/runner/work.js";
import { admittedStates, parkedKinds } from "../admission/admitted-work.js";
import { sourceOf } from "../admission/model.js";
import { usesShorts, usesYoutubeDescription } from "../admission/rules.js";
import { reviewsNarration } from "../reviews/rules.js";
import type { RevisionDeps } from "../revisions/model.js";
import { currentRevisionId } from "../revisions/repo.js";
import { getRevisionView, isDonePiece, isReadyOutput } from "../revisions/view.js";
import { settleScheduleRunsForProject } from "../schedules/repo.js";
import { editNeedsTiming } from "../video/edit-settings.js";
import { executionPlan, executionView, savedCatalogue } from "./runtime-plan.js";
import { workPieces } from "./work-records.js";

const workRow = z.object({
  id: z.string(),
  project_id: z.string(),
  revision_id: z.string(),
  stage_id: z.string(),
  kind: z.enum(stageKinds),
  state: z.enum(stageStates),
  fingerprint: z.string(),
});
export function executionStages(deps: RevisionDeps, projectId: string): readonly RunnerStage[] {
  const head = currentRevisionId(deps.db, projectId);
  if (head === undefined) return [];
  const view = getRevisionView(deps, projectId, head);
  const rows = deps.db
    .prepare(
      `SELECT DISTINCT w.* FROM revision_work w JOIN revision_work_reservations r ON r.work_id=w.id WHERE r.project_id=? AND r.revision_id=?`,
    )
    .all(projectId, head);
  const keys = new Set(
    deps.db
      .prepare("SELECT work_key FROM revision_work_reservations WHERE revision_id=?")
      .all(head)
      .map((row) => String(row.work_key)),
  );
  const futureKeys = new Map<string, ReadonlySet<string>>();
  return rows
    .filter((row) =>
      workPieces(deps.db, String(row.id)).some((piece) => {
        if (!keys.has(piece.key)) return false;
        // Hand-edited captions need no timing, unless the YouTube description, the shorts
        // or the video's edit read it.
        if (
          piece.key === "subtitles:timing" &&
          view?.revision.content.subtitleCues !== undefined &&
          !usesYoutubeDescription(view.revision.config) &&
          !usesShorts(view.revision.config) &&
          !editNeedsTiming(view.revision.config) &&
          !reviewsNarration(view.revision.config)
        )
          return false;
        if (piece.input.kind === "deferred" && piece.key.endsWith(":future")) {
          // One plan per version and saved catalogue: every placeholder of the same version
          // asked for the same plan again, a whole-project rebuild each time.
          const cacheKey = `${String(row.revision_id)}\u0000${String(row.recipe_context)}`;
          let deferred = futureKeys.get(cacheKey);
          if (deferred === undefined) {
            const origin = executionView(deps, projectId, String(row.revision_id));
            if (origin === undefined || row.recipe_context === null) return true;
            deferred = new Set(
              executionPlan(deps, origin, savedCatalogue(row.recipe_context))
                .recipes.filter((recipe) => recipe.deferred)
                .map((recipe) => recipe.key),
            );
            futureKeys.set(cacheKey, deferred);
          }
          return deferred.has(piece.key);
        }
        return true;
      }),
    )
    .map((value) => {
      const row = workRow.parse(value);
      return {
        id: row.stage_id,
        projectId,
        kind: row.kind,
        state: row.state,
        work: {
          projectId,
          revisionId: row.revision_id,
          workId: row.id,
          stageId: row.stage_id,
          kind: row.kind,
          fingerprint: row.fingerprint,
        },
      };
    });
}

// The view and the plan a sweep works out once. Reading a revision stats every output and
// every piece on disk and reads the article back, and planning it derives every recipe from
// the narration up; at twelve images that was a few dozen times over a run and nobody saw it,
// at 240 it is tens of thousands and the server stops answering. `pass` is the caller's
// scratch space for one sweep (`kernel/runner`): within it nothing writes the pieces or
// outputs these are read from, so the answer cannot have gone stale. Without one, every call
// works it out afresh, as it always did.
function passPlan<T>(pass: Map<string, unknown> | undefined, key: string, make: () => T): T {
  if (pass === undefined) return make();
  if (pass.has(key)) return pass.get(key) as T;
  const value = make();
  pass.set(key, value);
  return value;
}

export function invocationReady(
  deps: RevisionDeps,
  work: WorkRef,
  pass?: Map<string, unknown>,
): boolean {
  const row = deps.db
    .prepare(
      "SELECT recipe_context,retry_at FROM revision_work WHERE id=? AND project_id=? AND revision_id=?",
    )
    .get(work.workId, work.projectId, work.revisionId);
  if (row?.recipe_context === null || row === undefined) return false;
  // Waiting out a failure time can fix: `dueRetries` clears the wait when it runs out.
  if (row.retry_at !== null) return false;
  const view = passPlan(pass, `view:${work.projectId}:${work.revisionId}`, () =>
    executionView(deps, work.projectId, work.revisionId),
  );
  if (view === undefined) return false;
  // The catalogue is the work row's own, so it belongs in the key: two steps saved under
  // different catalogues must not share a plan.
  const plan = passPlan(
    pass,
    `plan:${work.projectId}:${work.revisionId}:${String(row.recipe_context)}`,
    () => executionPlan(deps, view, savedCatalogue(row.recipe_context)),
  );
  const pieces = workPieces(deps.db, work.workId);
  return pieces.some((piece) => {
    if (
      piece.state === "done" ||
      piece.dispatchState !== "allowed" ||
      piece.input.kind === "deferred"
    )
      return false;
    if (piece.continuation !== null) return true;
    const recipe = plan.recipes.find(
      (value) => value.key === piece.key && value.fingerprint === piece.fingerprint,
    );
    if (recipe === undefined || recipe.unresolved || recipe.deferred) return false;
    return recipe.dependsOn.every((key) => {
      const dependency = plan.work.find((value) => value.key === key);
      if (dependency?.disposition === "reuse" && !dependency.inflight) return true;
      // A dependency the step can do without (the document's cover) releases it once it has
      // failed for good; the step then runs without it. The fingerprint is unchanged: it
      // already names the missing cover, so a thumbnail made later marks the document
      // outdated rather than current.
      return (
        dependency !== undefined &&
        (optionalDeps[recipe.stage]?.includes(dependency.stage) ?? false) &&
        gaveUp(deps, work.projectId, key)
      );
    });
  });
}

// Whether the current run's step for `key` failed or was canceled and isn't waiting to try
// again by itself.
function gaveUp(deps: RevisionDeps, projectId: string, key: string): boolean {
  const row = deps.db
    .prepare(
      `SELECT w.state,w.retry_at FROM revision_work_reservations r
       JOIN revision_work w ON w.id=r.work_id
       JOIN project_heads h ON h.project_id=r.project_id AND h.revision_id=r.revision_id
       WHERE r.project_id=? AND r.work_key=?`,
    )
    .get(projectId, key);
  return (
    row !== undefined &&
    row.retry_at === null &&
    (row.state === "failed" || row.state === "canceled")
  );
}

export function executionStandings(
  deps: RevisionDeps,
  projectId: string,
  derived?: readonly RunnerStage[],
): readonly StageStanding[] {
  const revisionId = currentRevisionId(deps.db, projectId);
  const view = revisionId === undefined ? undefined : getRevisionView(deps, projectId, revisionId);
  if (view === undefined) return [];
  const work = derived ?? executionStages(deps, projectId);
  const standings = stageKinds.map((kind): StageStanding => {
    const source = sourceOf(view.revision.config.sources, kind);
    const group = work
      .filter((entry) => entry.kind === kind)
      .map((entry) => {
        const pieces = workPieces(deps.db, entry.work.workId);
        const retained =
          pieces.length > 0 &&
          pieces.every(
            (piece) =>
              view.outputs.some(
                (output) => output.workKey === piece.key && isReadyOutput(output),
              ) ||
              view.pieces.some(
                (output) =>
                  output.key === piece.key &&
                  isDonePiece(output) &&
                  (output.fingerprint === piece.fingerprint ||
                    madeFrom(deps, projectId, piece.key, output.fingerprint, piece.fingerprint)),
              ),
          );
        // Save can bind an existing asset without granting its placeholder invocation.
        return retained ? { ...entry, state: "done" as const } : entry;
      });
    let state: StageState =
      source === "off" ? "skipped" : source === "provide" ? "provided" : "pending";
    const retryAt = group.some((entry) => entry.state === "failed")
      ? null
      : latestRetry(deps, group);
    if (group.some((entry) => entry.state === "running")) state = "running";
    else if (group.some((entry) => entry.state === "failed")) state = "failed";
    else if (group.some((entry) => entry.state === "canceled")) state = "canceled";
    else if (group.length > 0)
      state = group.every((entry) => entry.state === "done")
        ? source === "provide"
          ? "provided"
          : "done"
        : "pending";
    const shown = standingState({ kind, state, source, retryAt });
    return shown === "pending" && retryAt !== null
      ? { kind, state: shown, source, retryAt }
      : { kind, state: shown, source };
  });
  const admitted = admittedStates(deps.db, projectId);
  const parked = parkedKinds(deps.db, projectId);
  return standings.map((stage) => ({
    ...stage,
    ...(admitted.has(`${stage.kind}:${stage.state}`) ? { admitted: true } : {}),
    ...(parked.has(stage.kind) ? { parked: true } : {}),
  }));
}

// A finished piece whose request was planned under this fingerprint: a placeholder is planned
// under the logical fingerprint, the finished piece carries the one its request resolved to.
function madeFrom(
  deps: RevisionDeps,
  projectId: string,
  key: string,
  done: string,
  planned: string,
): boolean {
  return (
    deps.db
      .prepare(
        `SELECT 1 FROM revision_work_pieces p JOIN revision_work w ON w.id=p.work_id
        WHERE w.project_id=? AND p.work_key=? AND p.state='done' AND p.fingerprint=? AND p.logical_fingerprint=? LIMIT 1`,
      )
      .get(projectId, key, done, planned) !== undefined
  );
}

// The latest wait among a stage's steps that went back to wait after a failure time can fix.
function latestRetry(deps: RevisionDeps, group: readonly RunnerStage[]): string | null {
  let latest: string | null = null;
  for (const entry of group) {
    if (entry.state !== "pending") continue;
    const at = deps.db
      .prepare("SELECT retry_at FROM revision_work WHERE id=?")
      .get(entry.work.workId)?.retry_at;
    if (typeof at === "string" && (latest === null || at > latest)) latest = at;
  }
  return latest;
}

// The stage rows brought up to date, and the steps they were derived from, so the runner's
// tick uses them rather than deriving the whole plan again.
export function projectStandings(deps: RevisionDeps, projectId: string): readonly RunnerStage[] {
  // One derivation serves every stage: each builds the whole execution plan.
  const work = executionStages(deps, projectId);
  const standings = executionStandings(deps, projectId, work);
  for (const stage of standings) {
    const all = work.filter((entry) => entry.kind === stage.kind);
    const invocations = metered(deps, all);
    const current = invocations.reduce((total, entry) => {
      if (entry.state === "done") return total + 1;
      const progress = deps.db
        .prepare("SELECT progress_current,progress_total FROM revision_work WHERE id=?")
        .get(entry.work.workId);
      return total + fraction(progress?.progress_current, progress?.progress_total);
    }, 0);
    // A failed step, or else one waiting to run again, says why on the stage row. A failed
    // stage keeps the moment it failed: needs_attention tells a narration retry started after
    // the failure (still going) from one started before it (spent) by it. A stage's start is
    // the moment it went running, kept through a wait to retry, between its steps (one done,
    // the next not claimed yet) and once it ends; a pending start is kept only then, so a
    // stage made again after it was done takes a new one when it runs. A done
    // stage keeps the moment it finished: the project's run length, the time left on a running
    // step and the usual time a step takes (`eta/history.ts`) read them, and a later save that
    // changes nothing in the stage moves neither.
    const failed =
      all.find((work) => work.state === "failed") ??
      (stage.retryAt === undefined || stage.retryAt === null
        ? undefined
        : all.find((work) => work.state === "pending"));
    const failure =
      failed === undefined
        ? undefined
        : deps.db
            .prepare("SELECT failure_reason,failure_kind FROM revision_work WHERE id=?")
            .get(failed.work.workId);
    deps.db
      .prepare(
        `UPDATE stages SET state=:state,failure_reason=:reason,failure_kind=:kind,retry_at=:retryAt,
           progress_current=:current,progress_total=:total,
           started_at=CASE
             WHEN :state='running' THEN CASE
               WHEN started_at IS NOT NULL AND state IN ('running','pending') THEN started_at
               ELSE :now END
             WHEN :state IN ('done','failed') THEN started_at
             WHEN :state='pending' AND :retryAt IS NOT NULL THEN started_at
             WHEN :state='pending' AND state IN ('running','pending') AND :current > 0 THEN started_at
             ELSE NULL END,
           finished_at=CASE
             WHEN :state='done' THEN CASE WHEN state='done' AND finished_at IS NOT NULL THEN finished_at ELSE :now END
             WHEN :state='failed' THEN CASE WHEN state='failed' AND finished_at IS NOT NULL THEN finished_at ELSE :now END
             ELSE NULL END
         WHERE project_id=:projectId AND kind=:stage`,
      )
      .run({
        state: stage.state,
        reason: textOf(failure?.failure_reason),
        kind: textOf(failure?.failure_kind),
        retryAt: stage.retryAt ?? null,
        current: invocations.length === 0 ? null : current,
        total: invocations.length === 0 ? null : invocations.length,
        now: deps.clock.now().toISOString(),
        projectId,
        stage: stage.kind,
      });
  }
  settleScheduleRunsForProject(deps.db, projectId, deps.clock.now().toISOString());
  return work;
}

// Progress moves one number and nothing else. The stage row already counts this invocation's
// last fraction, from the claim or the previous event, so it takes the difference instead
// of re-deriving the project: that derivation rebuilds every stage's plan and ran to seconds
// on a long article, which froze the process once per downloaded chunk. State changes still
// go through projectStandings.
export function recordWorkProgress(deps: RevisionDeps, event: StageProgressEvent): void {
  if (
    event.workId === undefined ||
    event.revisionId === undefined ||
    !Number.isFinite(event.current) ||
    !Number.isFinite(event.total) ||
    event.total <= 0
  )
    return;
  const before = deps.db
    .prepare(
      "SELECT progress_current,progress_total FROM revision_work WHERE id=? AND revision_id=? AND project_id=? AND kind=? AND state='running'",
    )
    .get(event.workId, event.revisionId, event.projectId, event.stage);
  if (before === undefined) return;
  const current = Math.max(0, Math.min(event.current, event.total));
  const counted = !(event.stage === "audio" && !spoken(deps, event.workId));
  deps.db
    .prepare("UPDATE revision_work SET progress_current=?,progress_total=? WHERE id=?")
    .run(current, event.total, event.workId);
  // Work an edit retired keeps running until it notices, but the stage row belongs to the
  // current revision's work and must not move with it.
  const head = currentRevisionId(deps.db, event.projectId);
  if (
    !counted ||
    head === undefined ||
    deps.db
      .prepare("SELECT 1 FROM revision_work_reservations WHERE work_id=? AND revision_id=? LIMIT 1")
      .get(event.workId, head) === undefined
  )
    return;
  const delta = current / event.total - fraction(before.progress_current, before.progress_total);
  if (delta === 0) return;
  const moved = deps.db
    .prepare(
      "UPDATE stages SET progress_current=MIN(progress_total,MAX(0,progress_current+?)) WHERE project_id=? AND kind=? AND progress_current IS NOT NULL AND progress_total IS NOT NULL",
    )
    .run(delta, event.projectId, event.stage);
  // A row no derivation has counted yet has nothing to adjust: derive it once.
  if (moved.changes === 0) projectStandings(deps, event.projectId);
}

// The Audio meter reads "chunk K of N", so it counts the spoken pieces only: preparing a
// chunk's text, joining the pieces and saving the files are steps of their own that would
// otherwise pad N past the chunks the Narration editor lists.
function metered(deps: RevisionDeps, invocations: readonly RunnerStage[]): readonly RunnerStage[] {
  if (invocations[0]?.kind !== "audio") return invocations;
  const pieces = invocations.filter((entry) => spoken(deps, entry.work.workId));
  return pieces.length === 0 ? invocations : pieces;
}

const spokenKey = /^audio:(?:intro|body|outro)(?::(?!concat$|future$).+)?$/;

function spoken(deps: RevisionDeps, workId: string): boolean {
  return workPieces(deps.db, workId).some((piece) => spokenKey.test(piece.key));
}

function textOf(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function fraction(current: unknown, total: unknown): number {
  if (typeof current !== "number" || typeof total !== "number" || total <= 0) return 0;
  return Math.max(0, Math.min(1, current / total));
}
