import { defaultSubtitles } from "@app/slices/subtitles/model.js";
import { useQuery } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { useApp } from "@/app-context";
import { channelQuery, defaultChannelId } from "@/channels/api";
import { withConfig } from "@/project/change-setting";
import { subtitlesFor } from "@/subtitles/config";
import { SubtitleControls } from "@/subtitles/controls";
import { StylePreview } from "@/video/style-preview";
import { editPreviewImageOf } from "./edit-preview-image.js";
import { revisionFileUrl } from "./revision-api.js";
import type { SettingsProps } from "./settings-section.js";

// How the captions look, with a rendered preview of them while the section is open.
export function CaptionSettings({
  view,
  edit,
  onChange,
  problem,
  open,
  onUploading,
}: Omit<SettingsProps, "parts"> & {
  readonly open: boolean;
  readonly onUploading: (uploading: boolean) => void;
}): ReactElement {
  const { api } = useApp();
  const { config } = edit;
  const video = config.sources.video !== "off";
  const subtitles = config.subtitles ?? defaultSubtitles;
  // The style preview draws on the establishing image or a cast picture, as Play's does.
  const cast = useQuery(channelQuery(api, config.channelId ?? defaultChannelId));
  const drawn = editPreviewImageOf(view, edit, cast.data?.cast ?? []);
  // The establishing image the preview is drawn on is its poster too.
  const drawnRecord =
    drawn?.image.kind === "output"
      ? view.outputs.find(
          (row) =>
            row.selected &&
            row.available &&
            drawn.image.kind === "output" &&
            row.output.id === drawn.image.outputId,
        )
      : undefined;
  const previewPoster =
    drawnRecord === undefined
      ? undefined
      : revisionFileUrl(api, view.revision.projectId, view.revision.id, drawnRecord.recordId);
  return (
    <>
      <div data-tour="project-subtitles">
        <SubtitleControls
          value={subtitles}
          format={config.format}
          language={config.language}
          audioEnabled={config.sources.audio !== "off"}
          videoEnabled={video}
          // With a video, the rendered style preview below shows the captions, as in Create.
          showPreview={!video}
          onChange={(next) =>
            onChange(withConfig(edit, { subtitles: subtitlesFor(next, config.sources) }))
          }
          onUploading={onUploading}
          problem={problem}
        />
      </div>
      {/* Mounted only while the section is open: each change renders a few seconds of video. */}
      {!open || !video ? null : (
        <StylePreview
          drawnOn={drawn?.drawnOn}
          poster={previewPoster}
          settings={{
            format: config.format,
            subtitles: {
              mode: subtitles.mode,
              fontId: subtitles.fontId,
              fontSize: subtitles.fontSize,
              position: subtitles.position ?? "bottom",
            },
            videoEdit: config.videoEdit,
            image: drawn?.image,
          }}
        />
      )}
    </>
  );
}
