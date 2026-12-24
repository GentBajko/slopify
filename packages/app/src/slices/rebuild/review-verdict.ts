import type { StageContext } from "../../kernel/runner/index.js";
import type { ReviewRecord } from "../reviews/model.js";
import { saveVerdict } from "../reviews/repo.js";
import type { ExportExecutionDeps } from "./runtime-export.js";
import { publishResult } from "./runtime-publication.js";
import type { WorkPiece } from "./work-records.js";

// Saves what a reviewer decided, finishes the review step with it, and says so when the item
// was kept and flagged: nothing more happens to that one until someone decides.
export async function recordVerdict(
  deps: ExportExecutionDeps,
  context: StageContext,
  piece: WorkPiece,
  decided: Pick<
    ReviewRecord,
    | "stage"
    | "itemKey"
    | "itemFingerprint"
    | "passed"
    | "reasons"
    | "outcome"
    | "attempt"
    | "answeredBy"
  >,
): Promise<void> {
  const { projectId, revisionId } = context.work;
  const saved = saveVerdict(deps.db, {
    ...decided,
    id: deps.ids.next(),
    projectId,
    revisionId,
    reviewFingerprint: piece.fingerprint,
    action: null,
    actionAt: null,
    redoState: decided.outcome === "redo" ? "pending" : null,
    redoError: null,
    actionBy: null,
    createdAt: deps.clock.now().toISOString(),
  });
  await publishResult(deps, context, piece, [], {
    verdictId: saved.id,
    passed: saved.passed,
    reasons: saved.reasons,
    outcome: saved.outcome,
    attempt: saved.attempt,
  });
  if (saved.outcome === "flagged")
    context.emit({
      type: "review.flagged",
      projectId,
      verdictId: saved.id,
      stage: saved.stage,
      itemKey: saved.itemKey,
      ...(saved.reasons[0] === undefined ? {} : { reason: saved.reasons[0] }),
      ...(saved.answeredBy === "agent" ? { byAgent: true } : {}),
    });
}
