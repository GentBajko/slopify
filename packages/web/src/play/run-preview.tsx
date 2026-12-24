import type { PlayDraftDocument } from "@app/slices/play-drafts/model.js";
import type { ReactElement } from "react";
import { previewImageOf } from "@/play/preview-image";
import type { PlayFormState } from "@/play/state";
import { StylePreview } from "@/video/style-preview";

// The picture under the Make button, with the captions and look the run will have, and its line.
export function runPreview(
  form: PlayFormState,
  document: PlayDraftDocument,
  cast: Parameters<typeof previewImageOf>[1],
  chosenFont: string | undefined,
): { readonly preview: ReactElement | undefined; readonly previewLine: string } {
  const previewOn = form.sources.video === "generate" && form.sources.images !== "off";
  const drawn = previewImageOf(form, cast);
  const captionMode = form.sources.audio === "off" ? "off" : form.subtitles.mode;
  const fontName = chosenFont ?? "Barlow";
  const preview = previewOn ? (
    <StylePreview
      // The dialog it opens in carries the title, "Preview with your captions and look".
      titled={false}
      drawnOn={drawn?.drawnOn}
      settings={{
        format: form.format,
        subtitles: {
          mode: captionMode,
          fontId: form.subtitles.fontId,
          fontSize: Number(document.form.subtitles.fontSize) || form.subtitles.fontSize,
          position: form.subtitles.position,
        },
        videoEdit: form.videoEdit,
        previewText: document.previewText,
        image: drawn?.image,
      }}
    />
  ) : undefined;
  const previewLine =
    captionMode === "burn-in"
      ? `Captions: ${fontName} ${String(form.subtitles.fontSize)}, ${form.subtitles.position.replace(/-/g, " ")}`
      : captionMode === "files"
        ? "Captions: caption files only"
        : "Captions: none";
  return { preview, previewLine };
}
