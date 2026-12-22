import { statSync } from "node:fs";
import { z } from "zod";
import { outputPath } from "../storage/layout.js";
import { outputSchema } from "../storage/schema.js";
import type { RevisionDeps } from "./model.js";

// ceiling: saved versions walked back looking for an earlier picture; past that Versions is
// the way to older ones.
const depth = 25;

export interface EarlierPicture {
  readonly revisionId: string;
  readonly recordId: string;
  readonly prompt: string | null;
  readonly savedAt: string;
}

const pictureRow = z.object({
  id: z.string(),
  revision_id: z.string(),
  descriptor: z.string(),
  path: z.string(),
  created_at: z.string(),
});

// The picture a slot held before the one in `recordId`: the nearest earlier saved version whose
// file for the same piece (`image:…`, `thumbnail:…`) differs and is still on disk. Undefined
// when there is none. Only that piece is read of each version: a whole one is megabytes.
export function earlierPicture(
  deps: Pick<RevisionDeps, "db" | "paths">,
  projectId: string,
  revisionId: string,
  recordId: string,
): EarlierPicture | undefined {
  const current = deps.db
    .prepare(
      "SELECT work_key, descriptor FROM revision_outputs WHERE project_id=? AND revision_id=? AND id=?",
    )
    .get(projectId, revisionId, recordId);
  if (current === undefined) return undefined;
  const shown = outputSchema.parse(JSON.parse(String(current.descriptor))).id;
  const rows = deps.db
    .prepare(
      `WITH RECURSIVE line(id, parent_id, step) AS (
         SELECT id, parent_id, 0 FROM project_revisions WHERE project_id=? AND id=?
         UNION ALL
         SELECT r.id, r.parent_id, line.step+1 FROM line
           JOIN project_revisions r ON r.id=line.parent_id AND r.project_id=?
           WHERE line.step < ?)
       SELECT o.id, o.revision_id, o.descriptor, a.path, v.created_at FROM line
         CROSS JOIN revision_outputs o ON o.revision_id=line.id AND o.selected=1 AND o.work_key=?
         JOIN project_assets a ON a.project_id=o.project_id AND a.id=o.asset_id
         JOIN project_revisions v ON v.id=line.id
       WHERE line.step > 0 ORDER BY line.step, o.created_at, o.id`,
    )
    .all(projectId, revisionId, projectId, depth, String(current.work_key))
    .map((row) => pictureRow.parse(row));
  const looked = new Set<string>();
  for (const row of rows) {
    if (looked.has(row.revision_id)) continue;
    const file = outputPath(deps.paths, projectId, row.path);
    if (statSync(file, { throwIfNoEntry: false })?.isFile() !== true) continue;
    looked.add(row.revision_id);
    const output = outputSchema.parse(JSON.parse(row.descriptor));
    if (output.id !== shown)
      return {
        revisionId: row.revision_id,
        recordId: row.id,
        prompt: output.meta.prompt ?? null,
        savedAt: row.created_at,
      };
  }
  return undefined;
}
