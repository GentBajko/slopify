import { readFileSync, statSync } from "node:fs";
import { outputPath, outputPaths } from "../storage/layout.js";
import type { OutputRole } from "../storage/model.js";
import { narrationJoinPiecesOfProject, narrationJoinsOfProject } from "./manifest-repo.js";
import type {
  ProjectRevision,
  RevisionDeps,
  RevisionOutputView,
  RevisionPieceView,
  RevisionView,
} from "./model.js";
import { currentRevisionId, outputsForRevision, piecesForRevision, revisionById } from "./repo.js";

export function getRevisionView(
  deps: RevisionDeps,
  projectId: string,
  revisionId: string,
): RevisionView | undefined {
  const revision = revisionById(deps.db, projectId, revisionId);
  if (revision === undefined) return undefined;
  // The project's files are read once and each looked for on disk once: a finished project's
  // version names over a thousand, and asking for them one at a time was most of this view,
  // which every page of the project and every step of a run builds.
  const paths = new Map<string, string>();
  for (const row of deps.db
    .prepare("SELECT id,path FROM project_assets WHERE project_id=?")
    .all(projectId))
    if (typeof row.id === "string" && typeof row.path === "string") paths.set(row.id, row.path);
  const onDisk = new Map<string, boolean>();
  const pathOf = outputPaths(deps.paths, projectId);
  const available = (assetId: string): boolean => {
    const known = onDisk.get(assetId);
    if (known !== undefined) return known;
    const path = paths.get(assetId);
    if (path === undefined) throw new Error(`Revision asset ${assetId} is not registered.`);
    const found = statSync(pathOf(path), { throwIfNoEntry: false })?.isFile() === true;
    onDisk.set(assetId, found);
    return found;
  };
  const outputs = outputsForRevision(deps.db, projectId, revisionId).map((row) => ({
    ...row,
    available: available(row.assetId),
  }));
  const pieces = piecesForRevision(deps.db, projectId, revisionId).map((row) => ({
    ...row,
    available: row.assetId === null || available(row.assetId),
  }));
  return {
    revision,
    outputs,
    pieces,
    current: currentRevisionId(deps.db, projectId) === revisionId,
    articleMarkdown: resolvedArticleMarkdown(deps, revision, outputs),
  };
}

// The Shorts step's pick, which the Shorts editor reads (`revision-shorts.tsx`).
const pickKey = "shorts:pick";

// The view as the project page reads it. What each finished part holds is left out except where
// the page shows it (a narration chunk's words, the shorts' pick): the prompts and timings of the
// others are most of a long video's version, megabytes sent and parsed before its player shows.
// Versions reads a version whole.
export function pageView(view: RevisionView): RevisionView {
  return {
    ...view,
    pieces: view.pieces.map((row) =>
      row.key === pickKey || (row.stageKind === "audio" && row.piece.kind === "chunk")
        ? row
        : { ...row, piece: { ...row.piece, payload: null } },
    ),
  };
}

// An output a step can read: selected, its file on disk and finished, narrowed to one role or
// one step's outputs when given.
export interface OutputMatch {
  readonly role?: OutputRole | undefined;
  readonly workKey?: string | undefined;
}

export function isReadyOutput(row: RevisionOutputView, match: OutputMatch = {}): boolean {
  return (
    row.selected &&
    row.available &&
    row.state === "ready" &&
    (match.role === undefined || row.output.role === match.role) &&
    (match.workKey === undefined || row.workKey === match.workKey)
  );
}

export function readyOutput(
  view: Pick<RevisionView, "outputs">,
  match: OutputMatch = {},
): RevisionOutputView | undefined {
  return view.outputs.find((row) => isReadyOutput(row, match));
}

// A piece a step can read: selected, its file (if any) on disk and done, under `key` when given.
export function isDonePiece(row: RevisionPieceView, key?: string): boolean {
  return (
    row.selected &&
    row.available &&
    row.piece.state === "done" &&
    (key === undefined || row.key === key)
  );
}

export function donePiece(
  view: Pick<RevisionView, "pieces">,
  key: string,
): RevisionPieceView | undefined {
  return view.pieces.find((row) => isDonePiece(row, key));
}

export function resolvedArticleMarkdown(
  deps: Pick<RevisionDeps, "paths">,
  revision: ProjectRevision,
  outputs: readonly RevisionOutputView[],
): string | null {
  if (revision.content.articleEdited === true && revision.content.articleMarkdown !== undefined)
    return revision.content.articleMarkdown;
  const article = outputs.find(
    (one) => one.selected && one.available && one.output.role === "article_md",
  );
  if (article !== undefined)
    return readFileSync(outputPath(deps.paths, revision.projectId, article.output.path), "utf8");
  return revision.config.sources.article === "provide"
    ? (revision.config.provided.article ?? null)
    : revision.config.sources.article === "off"
      ? ""
      : null;
}

// The view with the narration joins of every version of the project, for planning: turning
// softening on looks up the joins a finished word timing was made from
// (`rebuild/recipe-softening.ts`), which a later version no longer holds.
export function withEarlierJoins<T extends RevisionView>(
  deps: Pick<RevisionDeps, "db">,
  view: T,
): T {
  return {
    ...view,
    earlierJoins: narrationJoinsOfProject(deps.db, view.revision.projectId),
    earlierJoinPieces: narrationJoinPiecesOfProject(deps.db, view.revision.projectId),
  };
}
