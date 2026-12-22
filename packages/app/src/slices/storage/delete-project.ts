import { rmSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { errorText } from "../../kernel/errors.js";
import type { Log } from "../../kernel/log.js";
import type { Paths } from "../../kernel/paths.js";
import { derive } from "../../kernel/runner/graph.js";
import { stagesOf } from "../admission/repo.js";
import { dropReshaped } from "../social/reshape.js";
import { projectDir, renderCacheDir } from "./layout.js";
import type { ProjectPlaces } from "./places.js";
import { dropPreviews } from "./previews.js";

// Removing a project for good is refused while it is `running`; otherwise it removes the
// database rows and the folder. Delete on 07 Projects only moves a project to the trash
// (`slices/trash`); this runs from Settings → Trash's Delete now and the daily purge, so a
// project in the trash is found here too.

export interface DeleteDeps {
  readonly db: DatabaseSync;
  readonly paths: Paths;
  readonly log: Log;
  readonly hasInflight?: ((projectId: string) => boolean) | undefined;
}

export type DeleteRefusal =
  | "no-project"
  // A run in flight has files being written under it; stopping it is the user's
  // own decision to make first.
  | "running"
  // A file the OS will not let go of. The project stays listed with the error and Delete
  // can be pressed again.
  | "files";

export type DeleteResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: DeleteRefusal; readonly detail?: string };

// A run in flight: a call the runner holds, or a stage running or waiting out a retry.
export function projectBusy(
  deps: Pick<DeleteDeps, "db" | "hasInflight">,
  projectId: string,
): boolean {
  return (
    deps.hasInflight?.(projectId) === true || derive(stagesOf(deps.db, projectId)) === "running"
  );
}

export function deleteProject(deps: DeleteDeps, projectId: string): DeleteResult {
  if (deps.db.prepare("SELECT 1 FROM projects WHERE id = ?").get(projectId) === undefined) {
    return { ok: false, reason: "no-project" };
  }
  if (projectBusy(deps, projectId)) {
    return { ok: false, reason: "running" };
  }

  // Files first, rows second. A folder that would not go leaves the project listed; rows
  // removed first would leave the files orphaned under a project nothing names.
  const dir = projectDir(deps.paths, projectId);
  try {
    rmSync(dir, { recursive: true, force: true });
    rmSync(renderCacheDir(deps.paths, projectId), { recursive: true, force: true });
    // The pictures cut for its posts (`slices/social/reshape.ts`).
    dropReshaped(deps.paths, projectId);
    dropPreviews(deps.paths, projectId);
  } catch (error) {
    deps.log.write("warn", "project.delete", {
      projectId,
      detail: errorText(error),
    });
    return { ok: false, reason: "files", detail: errorText(error) };
  }

  // Stages, attempts, pieces and outputs go with it: every one of those tables declares
  // ON DELETE CASCADE on the project, and the connection runs with foreign keys on
  // (kernel/db/index.ts). A deleted project leaves no files and no rows.
  deps.db.prepare("DELETE FROM projects WHERE id = ?").run(projectId);
  const places = deps.paths.places;
  if (places !== undefined && "forget" in places) (places as ProjectPlaces).forget(projectId);
  return { ok: true };
}
