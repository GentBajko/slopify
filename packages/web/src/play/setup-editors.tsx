import type { Entry } from "@app/slices/library/model.js";
import type { ComponentProps } from "react";
import { Field, Input } from "@/components/kit/field";
import { PlayLanguage } from "@/language/play-language";
import { BrandKitControls } from "@/play/channel-picker";
import { ContentSection } from "@/play/content-section";
import { KeywordBlock } from "@/play/keywords";
import { type outputKindOf, publishes } from "@/play/output-kind";
import {
  ExtrasSection,
  ImagesSection,
  NarrationSection,
  VideoSection,
} from "@/play/outputs-section";
import { PausesAndChecks } from "@/play/pauses-and-checks";
import type { SetupListRow } from "@/play/setup-list";
import type { SetupRowId } from "@/play/setup-rows";

type KeywordProps = Required<ComponentProps<typeof KeywordBlock>>;

// What each setup row opens onto.
export function setupEditors({
  controls,
  entries,
  kind,
  fields,
  origins,
  topics,
  onKeyword,
}: {
  // What every section of the form takes.
  readonly controls: ComponentProps<typeof ImagesSection>;
  readonly entries: readonly Entry[];
  readonly kind: ReturnType<typeof outputKindOf>;
  readonly fields: KeywordProps["fields"];
  readonly origins: KeywordProps["origins"];
  readonly topics: readonly string[];
  readonly onKeyword: (field: string) => void;
}): Readonly<Record<SetupRowId, SetupListRow["editor"]>> {
  const { form, problem, update } = controls;
  return {
    title: (
      <div className="flex min-w-0 flex-col gap-4 py-2">
        {topics.length ? (
          <Field label="Title pattern" tip="play.title-pattern" error={problem("title")}>
            <Input
              data-play-field="title"
              value={form.title}
              maxLength={200}
              aria-invalid={problem("title") !== undefined}
              onChange={(event) => update({ title: event.target.value })}
            />
          </Field>
        ) : null}
        <KeywordBlock
          fields={fields}
          origins={origins}
          topics={topics}
          hide={topics}
          values={form.values}
          problem={problem}
          onChange={(name, value) => update({ values: { ...form.values, [name]: value } })}
        />
      </div>
    ),
    article: (
      <div className="flex min-w-0 flex-col gap-4">
        <ContentSection {...controls} entries={entries} />
        {form.sources.article === "off" ? null : <PlayLanguage />}
      </div>
    ),
    narration: <NarrationSection {...controls} entries={entries} onKeyword={onKeyword} />,
    images: <ImagesSection {...controls} />,
    video: <VideoSection {...controls} problemOf={problem} />,
    outputs: <ExtrasSection {...controls} publishing={publishes(kind)} entries={entries} />,
    reviews: <PausesAndChecks problem={problem} />,
    channel: <BrandKitControls />,
  };
}
