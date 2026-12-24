import { type MotionStyle, motionStyles } from "@app/slices/admission/model.js";
import {
  edgeSilenceSecondsMax,
  imageSecondsMax,
  imageSecondsMin,
  motionStyleLabels,
  silenceGapSecondsMax,
  zoomPercentMax,
} from "@app/slices/admission/rules.js";
import type { ReactElement } from "react";
import { Field, Select } from "@/components/kit/field";
import { Fold } from "@/components/kit/fold";
import { ShowFiguresToggle } from "@/play/describe-figures";
import { FormatPicker } from "@/play/format-picker";
import { withConfig } from "@/project/change-setting";
import { useVideoEditControls } from "@/video/edit-controls";
import { EditAmbientBed, EditLoudness, EditPauses } from "./edit-sound-and-scale.js";
import { NumberSetting } from "./number-setting.js";
import { SettingsGroup, type SettingsProps } from "./settings-section.js";

// The picture and sound of the finished video.
export function VideoSettings({ edit, onChange, problem, parts }: SettingsProps): ReactElement {
  const { config } = edit;
  const video = config.sources.video !== "off";
  // Cuts, transitions, the Look and animated images; an old project gets settings only once
  // one of them is changed.
  const videoEdit = useVideoEditControls({
    value: config.videoEdit,
    narrated: config.sources.audio !== "off",
    imageProvider: config.images?.provider ?? "",
    problem,
    language: config.language,
    onChange: (next) => onChange(withConfig(edit, { videoEdit: next })),
  });
  return (
    <>
      {parts.source("video")}
      <FormatPicker
        value={config.format}
        onPick={(format) => onChange(withConfig(edit, { format }))}
      />
      {video ? (
        <SettingsGroup title="Images and cuts">
          <NumberSetting
            label="Seconds per image"
            help="How long each image stays on screen, 1 to 600 seconds."
            error={problem("imageSeconds")}
            min={imageSecondsMin}
            max={imageSecondsMax}
            step={1}
            value={config.imageSeconds}
            onChange={(imageSeconds) => onChange(withConfig(edit, { imageSeconds }))}
          />
          <NumberSetting
            label="Zoom (%)"
            help="How far each image zooms over its time on screen; 0 keeps it still."
            error={problem("zoomPercent")}
            min={0}
            max={zoomPercentMax}
            step={0.5}
            value={config.zoomPercent}
            onChange={(zoomPercent) => onChange(withConfig(edit, { zoomPercent }))}
          />
          <Field label="Motion" help="A mix of zooms and pans keeps a long video watchable.">
            <Select
              value={config.motionStyle}
              onChange={(event) =>
                onChange(withConfig(edit, { motionStyle: event.target.value as MotionStyle }))
              }
            >
              {motionStyles.map((style) => (
                <option key={style} value={style}>
                  {motionStyleLabels[style]}
                </option>
              ))}
            </Select>
          </Field>
          <div className="space-y-4 md:col-span-2">
            {videoEdit.cuts}
            {videoEdit.codec}
            {videoEdit.look}
            {config.sources.audio === "generate" && config.audio?.describeFigures === true ? (
              <ShowFiguresToggle
                tip="project.edit.show-figures"
                value={config.showFigures}
                onChange={(on) => {
                  // Stored only when on.
                  const { showFigures: _old, ...rest } = config;
                  onChange({ ...edit, config: on ? { ...rest, showFigures: true } : rest });
                }}
              />
            ) : null}
          </div>
        </SettingsGroup>
      ) : null}
      <Fold
        summary="Sound polish"
        state={config.sources.audio === "off" ? "Silence only" : "Pauses, volume and silences"}
      >
        <div className="mt-3 space-y-6">
          <div className="grid min-w-0 gap-4 md:grid-cols-2">
            <NumberSetting
              label="Silence gap (seconds)"
              help="Quiet between the intro, the narration and the outro, when either is set."
              error={problem("silenceGapSeconds")}
              min={0}
              max={silenceGapSecondsMax}
              step={0.1}
              value={config.silenceGapSeconds}
              onChange={(silenceGapSeconds) => onChange(withConfig(edit, { silenceGapSeconds }))}
            />
            {config.sources.audio === "off" ? null : (
              <NumberSetting
                label="Silence at start and end (seconds)"
                help="Quiet before the narration starts and after it ends."
                error={problem("edgeSilenceSeconds")}
                min={0}
                max={edgeSilenceSecondsMax}
                step={0.5}
                value={config.edgeSilenceSeconds}
                onChange={(edgeSilenceSeconds) =>
                  onChange(withConfig(edit, { edgeSilenceSeconds }))
                }
              />
            )}
          </div>
          {config.sources.audio === "off" ? null : (
            <>
              <EditPauses edit={edit} problem={problem} onChange={onChange} />
              <EditLoudness edit={edit} problem={problem} onChange={onChange} />
              {video ? <EditAmbientBed edit={edit} problem={problem} onChange={onChange} /> : null}
            </>
          )}
        </div>
      </Fold>
    </>
  );
}
