import type { stageKinds } from "@app/kernel/pipeline.js";
import { titleMax } from "@app/slices/admission/rules.js";
import {
  channelName,
  extrasName,
  setupSectionNames,
} from "@app/slices/project-templates/setup-sections.js";
import { useQuery } from "@tanstack/react-query";
import { type ReactElement, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useApp } from "@/app-context";
import { Field, Input } from "@/components/kit/field";
import { RailButton } from "@/components/kit/rail";
import { RevisionLanguage } from "@/language/revision-language";
import { withConfig } from "@/project/change-setting";
import { entriesQuery, promptsQuery, providersQuery, voicesQuery } from "@/queries";
import { ArticleSettings } from "./article-settings.js";
import { CaptionSettings } from "./caption-settings.js";
import { EditChannel } from "./edit-channel.js";
import { ExtrasSettings } from "./extras-settings.js";
import { IntroOutro } from "./intro-outro-setting.js";
import { RevisionNarration } from "./revision-narration.js";
import { type PromptPart, RevisionPrompts } from "./revision-prompts.js";
import { RevisionProviders } from "./revision-providers.js";
import { RevisionReviews } from "./revision-reviews.js";
import { RevisionSource } from "./revision-source.js";
import type { EditorProps, EditSection } from "./revision-workspace.js";
import { SettingsGroup, type SettingsParts, SettingsSection } from "./settings-section.js";
import { VideoSettings } from "./video-settings.js";

export function RevisionForm(
  props: EditorProps & {
    readonly renderContent?: (props: EditorProps) => ReactNode;
    // The section an address opened the settings on, or the one open before a save.
    readonly opening?: EditSection | undefined;
    // Told which section is open, so the settings can open on it again after a save.
    readonly onSection?: (section: EditSection) => void;
    // The pauses for this run, at the top of Pauses and checks: they take effect at once.
    readonly checks?: ReactNode;
  },
): ReactElement {
  const { view, edit, onChange, onPending, fields } = props;
  const [section, setSection] = useState<EditSection>(
    props.focus?.section ?? props.opening ?? "title",
  );
  // A change asked for from the project page opens the section it belongs to; Rename puts
  // the cursor in the title.
  const titleField = useRef<HTMLInputElement>(null);
  const [renaming, setRenaming] = useState(0);
  useEffect(() => {
    if (props.focus === undefined) return;
    setSection(props.focus.section);
    if (props.focus.section === "title") setRenaming((count) => count + 1);
  }, [props.focus]);
  // Once the title's section is on screen.
  useEffect(() => {
    if (renaming > 0) titleField.current?.focus();
  }, [renaming]);
  useEffect(() => {
    if (props.opening !== undefined) setSection(props.opening);
  }, [props.opening]);
  const { onSection } = props;
  useEffect(() => {
    onSection?.(section);
  }, [onSection, section]);
  const [pending, setPending] = useState({ font: false, content: false, music: false });
  useEffect(() => {
    onPending(pending.font || pending.content || pending.music);
  }, [onPending, pending]);
  const markFont = useCallback((active: boolean): void => {
    setPending((current) => (current.font === active ? current : { ...current, font: active }));
  }, []);
  const markContent = useCallback((active: boolean): void => {
    setPending((current) =>
      current.content === active ? current : { ...current, content: active },
    );
  }, []);
  const markMusic = useCallback((active: boolean): void => {
    setPending((current) => (current.music === active ? current : { ...current, music: active }));
  }, []);
  const { api } = useApp();
  const providers = useQuery(providersQuery(api));
  const voices = useQuery(voicesQuery(api));
  const prompts = useQuery(promptsQuery(api));
  const entries = useQuery(entriesQuery(api));
  const { config } = edit;
  const problem = (field: string) =>
    fields.find(
      (one) =>
        one.field === field ||
        one.field === `config.${field}` ||
        one.field === `edit.config.${field}`,
    )?.message;
  // Named as Create's rows and Edit template's sections are (`setup-sections.ts`). Captions, the
  // made captions' own words, is the project's alone.
  const sections: readonly {
    readonly id: EditSection;
    readonly label: string;
    readonly badge?: string;
  }[] = [
    { id: "title", label: setupSectionNames.topic },
    {
      id: "article",
      label: setupSectionNames.article,
      ...(edit.content.articleEdited ? { badge: "edited" } : {}),
    },
    { id: "narration", label: setupSectionNames.narration },
    {
      id: "images",
      label: setupSectionNames.images,
      badge: String(edit.content.imageOrder.length),
    },
    { id: "video", label: setupSectionNames.video },
    ...(config.sources.article === "off"
      ? []
      : [
          {
            id: "captions" as const,
            label: "Captions",
            ...(edit.content.subtitleCues === undefined
              ? {}
              : { badge: String(edit.content.subtitleCues.cues.length) }),
          },
        ]),
    { id: "outputs", label: extrasName },
    {
      id: "checks",
      label: setupSectionNames.checks,
      ...(config.reviews === undefined ? {} : { badge: "on" }),
    },
    { id: "channel", label: channelName },
  ];
  const current = sections.some((one) => one.id === section) ? section : "title";
  const promptList = prompts.data?.prompts ?? [];
  const entryList = entries.data?.entries ?? [];
  const parts: SettingsParts = {
    source: (kind: (typeof stageKinds)[number]) => (
      <RevisionSource
        kind={kind}
        edit={edit}
        articleMarkdown={view.articleMarkdown}
        problem={problem}
        onChange={onChange}
      />
    ),
    providers: (part: "text" | "voice" | "images") => (
      <RevisionProviders
        part={part}
        projectId={view.revision.projectId}
        edit={edit}
        providers={providers.data?.providers ?? []}
        voices={voices.data?.voices ?? []}
        onChange={onChange}
      />
    ),
    prompts: (part: PromptPart) => (
      <RevisionPrompts
        part={part}
        edit={edit}
        projectId={view.revision.projectId}
        saved={view.revision.config.imagePrompts}
        prompts={promptList}
        entries={entryList}
        onChange={onChange}
      />
    ),
  };
  return (
    <div className="grid min-w-0 gap-6 md:grid-cols-[180px_minmax(0,1fr)]">
      <nav aria-label="Edit sections" className="min-w-0 md:sticky md:top-4 md:self-start">
        {/* Narrow, the sections wrap onto lines rather than scroll out of sight. */}
        <ul className="m-0 flex list-none flex-wrap gap-1 p-0 md:flex-col md:flex-nowrap">
          {sections.map((one) => (
            <li key={one.id} className="shrink-0">
              <RailButton
                current={one.id === current}
                onClick={() => setSection(one.id)}
                meta={one.badge}
                className="whitespace-nowrap"
              >
                {one.label}
              </RailButton>
            </li>
          ))}
        </ul>
      </nav>
      {/* A read-only project's settings are read, section by section, never changed: the
          sections stay pressable, the fields do not. */}
      <fieldset disabled={props.readOnly === true} className="m-0 min-w-0 space-y-6 border-0 p-0">
        {Object.entries({
          providers: providers.error,
          voices: voices.error,
          prompts: prompts.error,
          entries: entries.error,
        }).flatMap(([name, error]) =>
          error === null
            ? []
            : [
                <p key={name} role="alert" className="m-0 text-small text-danger">
                  {error.message}
                </p>,
              ],
        )}
        {fields.length === 0 ? null : (
          <ul role="alert" className="m-0 space-y-1 pl-5 text-small text-danger">
            {fields.map((field) => (
              <li key={`${field.field}-${field.message}`}>{field.message}</li>
            ))}
          </ul>
        )}
        <SettingsSection id="title" label={setupSectionNames.topic} current={current}>
          <Field label="Project title" error={problem("title")}>
            <Input
              ref={titleField}
              value={config.title}
              maxLength={titleMax}
              onChange={(event) => onChange(withConfig(edit, { title: event.target.value }))}
            />
          </Field>
          {parts.prompts("keywords")}
        </SettingsSection>
        <SettingsSection id="article" label={setupSectionNames.article} current={current}>
          <ArticleSettings
            view={view}
            edit={edit}
            onChange={onChange}
            problem={problem}
            parts={parts}
          />
        </SettingsSection>
        <SettingsSection id="narration" label={setupSectionNames.narration} current={current}>
          {parts.source("audio")}
          {parts.providers("voice")}
          <RevisionNarration
            edit={edit}
            view={view}
            prompts={promptList}
            error={problem("narrationPrompt")}
            onChange={onChange}
          />
          <SettingsGroup title="Intro and outro">
            {(["intro", "outro"] as const).map((category) => (
              <IntroOutro
                key={category}
                category={category}
                view={view}
                edit={edit}
                entries={entryList}
                onChange={onChange}
              />
            ))}
          </SettingsGroup>
          {parts.prompts("narration")}
        </SettingsSection>
        <SettingsSection id="images" label={setupSectionNames.images} current={current}>
          {parts.source("images")}
          {parts.providers("images")}
          {parts.prompts("images")}
        </SettingsSection>
        <SettingsSection id="video" label={setupSectionNames.video} current={current}>
          <VideoSettings
            view={view}
            edit={edit}
            onChange={onChange}
            problem={problem}
            parts={parts}
          />
        </SettingsSection>
        <SettingsSection id="captions" label="Captions" current={current}>
          <CaptionSettings
            view={view}
            edit={edit}
            onChange={onChange}
            problem={problem}
            open={current === "captions"}
            onUploading={markFont}
          />
        </SettingsSection>
        <SettingsSection id="outputs" label={extrasName} current={current}>
          <ExtrasSettings
            view={view}
            edit={edit}
            onChange={onChange}
            problem={problem}
            parts={parts}
            prompts={promptList}
            onMusicPending={markMusic}
          />
        </SettingsSection>
        <SettingsSection id="checks" label={setupSectionNames.checks} current={current}>
          {props.checks}
          <RevisionReviews
            edit={edit}
            providers={providers.data?.providers ?? []}
            prompts={promptList}
            problem={problem}
            onChange={onChange}
          />
          {parts.prompts("checks")}
        </SettingsSection>
        <SettingsSection id="channel" label={channelName} current={current}>
          <EditChannel
            edit={edit}
            saved={view.revision.config}
            problem={problem}
            onChange={onChange}
          />
          <RevisionLanguage edit={edit} error={problem("language")} onChange={onChange} />
        </SettingsSection>
        {props.renderContent?.({
          view,
          edit,
          fields,
          onChange,
          onPending: markContent,
          section: current,
        })}
      </fieldset>
    </div>
  );
}
