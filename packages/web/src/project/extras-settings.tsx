import { sourceOf } from "@app/slices/admission/model.js";
import { type ReactElement, useId } from "react";
import type { Prompt } from "@/api";
import { DocumentThemePicker } from "@/components/document-theme-picker";
import { Field } from "@/components/kit/field";
import { withConfig } from "@/project/change-setting";
import { RevisionShorts } from "./revision-shorts.js";
import { RevisionYoutube } from "./revision-youtube.js";
import type { SettingsProps } from "./settings-section.js";

// What is made beside the video: the thumbnail, the YouTube text, Shorts and the PDF.
export function ExtrasSettings({
  view,
  edit,
  onChange,
  problem,
  parts,
  prompts,
  onMusicPending,
}: SettingsProps & {
  readonly prompts: readonly Prompt[];
  readonly onMusicPending: (pending: boolean) => void;
}): ReactElement {
  const { config } = edit;
  const formId = useId();
  return (
    <>
      {parts.source("thumbnail")}
      <RevisionYoutube
        edit={edit}
        view={view}
        prompts={prompts}
        problem={problem}
        onChange={onChange}
      />
      {config.sources.audio !== "off" || config.shorts?.enabled === true ? (
        <section aria-label="Shorts" className="space-y-4">
          <h3 className="m-0 text-title-3">Shorts</h3>
          <RevisionShorts
            edit={edit}
            view={view}
            prompts={prompts}
            problem={problem}
            onChange={onChange}
            onPending={onMusicPending}
          />
        </section>
      ) : null}
      {parts.source("document")}
      {/* The look only once there is a PDF to lay out. */}
      {config.sources.article === "off" || sourceOf(config.sources, "document") === "off" ? null : (
        <div className="grid min-w-0 gap-4 md:grid-cols-2">
          <Field
            label="PDF look"
            id={`${formId}-document-theme`}
            help="One of the three ready looks, or one of your PDF looks."
          >
            <DocumentThemePicker
              id={`${formId}-document-theme`}
              disabled={false}
              value={config.document}
              onChange={(document) => {
                onChange(withConfig(edit, { document }));
              }}
            />
          </Field>
        </div>
      )}
      {parts.prompts("outputs")}
    </>
  );
}
