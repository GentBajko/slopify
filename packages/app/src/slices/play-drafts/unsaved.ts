import type { DraftReviewDeps, DraftView, PlayDraftDocument } from "./model.js";

// A setup nobody saved, as Create's review reads a draft: a template being edited, or the run a
// schedule would start.
export function unsavedDraft(
  deps: Pick<DraftReviewDeps, "clock" | "uuid">,
  document: PlayDraftDocument,
): DraftView {
  const at = deps.clock.now().toISOString();
  return {
    draft: { id: deps.uuid(), version: 1, createdAt: at, updatedAt: at, document },
    attachments: [],
    review: null,
    pendingStart: null,
    start: null,
  };
}
