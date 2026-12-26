import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { failureId, stageKinds, stageStates } from "../../kernel/pipeline.js";
import { type StageProgress, standingState } from "../../kernel/runner/graph.js";
import { notTemplateSample } from "../template-studio/repo.js";
import { admittedInItsState, parkedOnReview } from "./admitted-work.js";
import type { Project, RunConfig, Stage } from "./model.js";
import { formats, stageSources } from "./model.js";
import { runConfigSchema } from "./schema.js";

export { runConfigSchema, runDraftSchema } from "./schema.js";

const projectRow = z.object({
  id: z.string(),
  title: z.string(),
  format: z.enum(formats),
  config: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  paused: z.number().default(0),
});

const standingRow = z.object({
  project_id: z.string(),
  kind: z.enum(stageKinds),
  state: z.enum(stageStates),
  progress_current: z.number().nullable(),
  progress_total: z.number().nullable(),
  source: z.enum(stageSources),
  retry_at: z.string().nullable(),
  admitted: z.number(),
  parked: z.number(),
});

const stageRow = z.object({
  id: z.string(),
  project_id: z.string(),
  kind: z.enum(stageKinds),
  source: z.enum(stageSources),
  state: z.enum(stageStates),
  failure_reason: z.string().nullable(),
  attempt_count: z.number(),
  progress_current: z.number().nullable(),
  progress_total: z.number().nullable(),
  started_at: z.string().nullable(),
  finished_at: z.string().nullable(),
  failure_kind: z.string().nullable().optional(),
  retry_at: z.string().nullable().optional(),
  admitted: z.number(),
  parked: z.number(),
});

export function insertProject(db: DatabaseSync, project: Project): void {
  db.prepare(
    "INSERT INTO projects (id, title, format, config, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(
    project.id,
    project.title,
    project.format,
    JSON.stringify(project.config),
    project.createdAt,
    project.updatedAt,
  );
  if (project.paused === true) setProjectPaused(db, project.id, true, project.updatedAt);
}

// A project in the trash (`project_trash`, Settings → Trash) is not found by any of these
// reads: it is listed nowhere, opens nowhere and takes no action until it is restored.
// `slices/trash` and `slices/storage/delete-project.ts` read the table directly.
export function liveProject(alias = "projects", column = "id"): string {
  return `NOT EXISTS (SELECT 1 FROM project_trash WHERE project_trash.project_id = ${alias}.${column})`;
}

// The clause and its parameter that limit a query to one project, when `projectId` is given.
export function oneProject(
  alias: string,
  projectId: string | undefined,
): { readonly sql: string; readonly params: readonly string[] } {
  return projectId === undefined
    ? { sql: "", params: [] }
    : { sql: ` AND ${alias}.project_id=?`, params: [projectId] };
}

export function projectTrashed(db: DatabaseSync, id: string): boolean {
  return db.prepare("SELECT 1 FROM project_trash WHERE project_id = ?").get(id) !== undefined;
}

export function projectById(db: DatabaseSync, id: string): Project | undefined {
  const row = db.prepare(`${projectSelect} WHERE projects.id = ? AND ${liveProject()}`).get(id);
  return row === undefined ? undefined : toProject(projectRow.parse(row));
}

// The same, trash or not: a backup carries a project in the trash and checks it can be read.
export function projectByIdIncludingTrash(db: DatabaseSync, id: string): Project | undefined {
  const row = db.prepare(`${projectSelect} WHERE projects.id = ?`).get(id);
  return row === undefined ? undefined : toProject(projectRow.parse(row));
}

// Existence alone, for a caller that needs no run configuration: `slices/cancel` only
// asks whether the id names a project, and parsing the config to answer that would tie
// cancelling to a schema it never reads.
export function projectExists(db: DatabaseSync, id: string): boolean {
  return (
    db.prepare(`SELECT 1 FROM projects WHERE id = ? AND ${liveProject()}`).get(id) !== undefined
  );
}

// Newest first.
export function listProjects(db: DatabaseSync): Project[] {
  return db
    .prepare(
      `${projectSelect} WHERE ${liveProject()} AND ${notTemplateSample()} ORDER BY created_at DESC, id DESC`,
    )
    .all()
    .map((row) => toProject(projectRow.parse(row)));
}

// What 07 Projects needs of every project's stages and no more: the state each one is in,
// how far through itself a running one is, and when one waiting to run again by itself tries
// (without it, `derive` reads that run as waiting its turn while its own page says Running).
// One statement for the whole list rather than `stagesOf` per row, and a few columns rather
// than the whole stage table, because the screen shows a status word and a meter and reads
// nothing else from a stage. One project's alone when `projectId` is given.
export function stageStandingsByProject(
  db: DatabaseSync,
  projectId?: string,
): Map<string, StageProgress[]> {
  const grouped = new Map<string, StageProgress[]>();
  const select = `SELECT project_id, kind, state, progress_current, progress_total, source, retry_at, ${admittedInItsState("stages")} AS admitted, ${parkedOnReview("stages")} AS parked FROM stages${
    projectId === undefined ? "" : " WHERE project_id=?"
  } ORDER BY rowid`;
  const rows =
    projectId === undefined ? db.prepare(select).all() : db.prepare(select).all(projectId);
  for (const row of rows) {
    const parsed = standingRow.parse(row);
    const standing: StageProgress = {
      kind: parsed.kind,
      state: standingState({ ...parsed, retryAt: parsed.retry_at }),
      progressCurrent: parsed.progress_current,
      progressTotal: parsed.progress_total,
      source: parsed.source,
      ...(parsed.retry_at === null ? {} : { retryAt: parsed.retry_at }),
      ...(parsed.admitted === 1 ? { admitted: true } : {}),
      ...(parsed.parked === 1 ? { parked: true } : {}),
    };
    const seen = grouped.get(parsed.project_id);
    if (seen === undefined) {
      grouped.set(parsed.project_id, [standing]);
    } else {
      seen.push(standing);
    }
  }
  return grouped;
}

const failedRow = z.object({
  project_id: z.string(),
  kind: z.enum(stageKinds),
  finished_at: z.string().nullable(),
});

// Each project's failed steps by their identity (`kernel/pipeline.ts` failureId), in the
// run's order, so a failure is told apart from one before it.
export function stepFailuresByProject(db: DatabaseSync): ReadonlyMap<string, readonly string[]> {
  const failures = new Map<string, string[]>();
  for (const row of db
    .prepare("SELECT project_id, kind, finished_at FROM stages WHERE state='failed' ORDER BY rowid")
    .all()) {
    const failed = failedRow.parse(row);
    failures.set(failed.project_id, [
      ...(failures.get(failed.project_id) ?? []),
      failureId(failed.kind, failed.finished_at),
    ]);
  }
  return failures;
}

export function stagesOf(db: DatabaseSync, projectId: string): Stage[] {
  return db
    .prepare(
      `SELECT *, ${admittedInItsState("stages")} AS admitted, ${parkedOnReview("stages")} AS parked FROM stages WHERE project_id = ? ORDER BY rowid`,
    )
    .all(projectId)
    .map((row) => toStage(stageRow.parse(row)));
}

function toProject(row: z.infer<typeof projectRow>): Project {
  return {
    id: row.id,
    title: row.title,
    format: row.format,
    config: parseConfig(row.config),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    paused: row.paused === 1,
  };
}

const projectSelect =
  "SELECT projects.*, COALESCE(project_controls.paused, 0) AS paused FROM projects LEFT JOIN project_controls ON project_controls.project_id = projects.id";

export function projectPaused(db: DatabaseSync, projectId: string): boolean {
  return (
    db.prepare("SELECT paused FROM project_controls WHERE project_id = ?").get(projectId)
      ?.paused === 1
  );
}

export function setProjectPaused(
  db: DatabaseSync,
  projectId: string,
  paused: boolean,
  at: string,
): void {
  db.prepare(
    `INSERT INTO project_controls (project_id, paused, pauses) VALUES (?1, ?2, ?2)
     ON CONFLICT(project_id) DO UPDATE SET pauses = pauses + (excluded.paused = 1 AND paused = 0),
       paused = excluded.paused`,
  ).run(projectId, paused ? 1 : 0);
  db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(at, projectId);
}

export function updateProjectConfig(
  db: DatabaseSync,
  projectId: string,
  config: RunConfig,
  at: string,
): void {
  if (db.prepare("SELECT 1 FROM project_heads WHERE project_id=?").get(projectId) !== undefined)
    throw new Error("Versioned project configuration must be saved through revisions.");
  db.prepare("UPDATE projects SET config = ?, updated_at = ? WHERE id = ?").run(
    JSON.stringify(config),
    at,
    projectId,
  );
}

// A JSON column never reaches a caller as a string.
function parseConfig(config: string): RunConfig {
  const parsed: unknown = JSON.parse(config);
  return runConfigSchema.parse(parsed);
}

function toStage(row: z.infer<typeof stageRow>): Stage {
  return {
    id: row.id,
    projectId: row.project_id,
    kind: row.kind,
    source: row.source,
    state: standingState({ ...row, retryAt: row.retry_at }),
    failureReason: row.failure_reason,
    attemptCount: row.attempt_count,
    progressCurrent: row.progress_current,
    progressTotal: row.progress_total,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    ...(row.failure_kind === null || row.failure_kind === undefined
      ? {}
      : { failureKind: row.failure_kind }),
    ...(row.retry_at === null || row.retry_at === undefined ? {} : { retryAt: row.retry_at }),
    ...(row.admitted === 1 ? { admitted: true } : {}),
    ...(row.parked === 1 ? { parked: true } : {}),
  };
}
