import type { RevisionEdit, RevisionView } from "@app/slices/revisions/model.js";
import type { CastMember } from "@/channels/api";
import { castPreviewImage, type PreviewImage } from "@/play/preview-image";

// The picture Edit project's style preview is drawn on, as Play's is (`play/preview-image.ts`):
// the establishing image the project already has (its saved output), else a picture of the
// cast member the title names, else the first cast member with one. Undefined keeps the
// sample stills.
export function editPreviewImageOf(
  view: RevisionView,
  edit: RevisionEdit,
  cast: readonly CastMember[],
): PreviewImage | undefined {
  const reference = view.outputs.find(
    (row) => row.selected && row.available && row.output.role === "reference",
  );
  if (edit.config.reference !== undefined && reference !== undefined)
    return {
      image: { kind: "output", outputId: reference.output.id },
      drawnOn: "the establishing image",
    };
  return castPreviewImage(cast, edit.config.title, edit.config.values ?? {});
}
