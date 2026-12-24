import { render } from "@app/slices/admission/substitute.js";
import { topicKeywords } from "@app/slices/project-templates/one-off.js";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useApp } from "@/app-context";
import { channelsQuery, defaultChannelId } from "@/channels/api";
import { useCurrentChannel } from "@/channels/current";
import { channelOfTemplate } from "@/channels/members-tabs";
import { Callout } from "@/components/kit/callout";
import { Drawer } from "@/components/kit/drawer";
import { Workspace } from "@/components/kit/layout";
import { StartFromPicture } from "@/designs/start";
import { usePlayDraft } from "@/lib/form-drafts";
import { modelsKey, modelsQuery, type ProviderModels } from "@/lib/models";
import { admission, keywordOrigins } from "@/play/admission";
import { ChannelFor, useDraftCast } from "@/play/channel-picker";
import { checkpointTarget } from "@/play/checkpoints";
import { CreateHeader } from "@/play/create-header";
import { usePlaySession } from "@/play/draft-context";
import { fieldProblems } from "@/play/field-problems";
import { focusPlayField, playFieldTarget } from "@/play/field-targets";
import { outputKindOf, rowShown } from "@/play/output-kind";
import { OutputPicker } from "@/play/output-picker";
import { RowCommand, usePlayCommands } from "@/play/play-commands";
import { readinessProblems, type SetupProblem, setupProblems } from "@/play/problems";
import { ReviewSection } from "@/play/review-section";
import { pendingReviewUpload, startLabel } from "@/play/review-state";
import { useTemplateOrigin } from "@/play/row-origin";
import { rowOrigins } from "@/play/row-origins";
import { runPreview } from "@/play/run-preview";
import { SaveTemplateDialog } from "@/play/save-template-dialog";
import type { PlaySection } from "@/play/sections";
import { SeenBefore } from "@/play/seen-before";
import { setupEditors } from "@/play/setup-editors";
import { SetupList, type SetupListRow } from "@/play/setup-list";
import { rowLabel, rowSummary, type SetupRowId, setupRows } from "@/play/setup-rows";
import { MakeBar, MakeButton, StartRail, useNarrow, usePhone } from "@/play/start-rail";
import { llmUsesOf, type PlayFormState, type UploadSlot, withoutUpload } from "@/play/state";
import { TemplateField, useAddableStarters, useStarterPick } from "@/play/template-field";
import { templateLibrary } from "@/play/template-library";
import { MoreVideos, TopicFields } from "@/play/topic-fields";
import { useCoversKey } from "@/play/use-covers-key";
import { useFirstRunDefaults } from "@/play/use-draft-session";
import { useOpenRows } from "@/play/use-open-rows";
import { usePlayTutorial } from "@/play/use-play-tutorial";
import { useSeenFields } from "@/play/use-seen-fields";
import { voiceToAdd } from "@/play/voice-to-add";
import { entriesQuery, promptsQuery, providersQuery, settingsQuery, voicesQuery } from "@/queries";
import { fontsKey, listFonts } from "@/subtitles/api";
import { subtitlesFor } from "@/subtitles/config";
import { templatesQuery } from "@/templates/api";
import { useTutorial, useTutorialEvent } from "@/tutorial/context";

export function PlayRoute() {
  const navigate = useNavigate();
  return (
    <PlayForm
      onCreated={(projectId) => {
        void navigate({ to: "/projects/$projectId", params: { projectId } });
      }}
    />
  );
}

// Create is one screen, top to bottom: what is being made, what it starts from, what it is
// about (and more topics for more videos), then one row per part of the run, each a plain
// sentence with Change opening its editor in place, one at a time. The Make button, the length
// and the estimate sit in the right rail, with the one next thing to do under the button.
export function PlayForm({ onCreated }: { readonly onCreated: (projectId: string) => void }) {
  const { api } = useApp();
  const tutorial = useTutorial();
  const tutorialEvent = useTutorialEvent();
  const cache = useQueryClient();

  const providers = useQuery(providersQuery(api));
  const prompts = useQuery(promptsQuery(api));
  const entries = useQuery(entriesQuery(api));
  const voices = useQuery(voicesQuery(api));
  const settings = useQuery(settingsQuery(api));
  const channels = useQuery(channelsQuery(api));
  const templates = useQuery(templatesQuery(api));
  const fonts = useQuery({ queryKey: fontsKey, queryFn: () => listFonts(api), staleTime: 60_000 });

  const [form, setForm] = usePlayDraft();
  // The picked services' model lists, so a row names a model as its service does ("Sonnet 5.5",
  // not "sonnet"). Read once here; the pickers keep them fresh while a row is open. Each service
  // once, and none before one is picked.
  const pickedServices = [
    ...new Set([form.llm.provider, form.audio.provider, form.images.provider]),
  ].filter((provider) => provider !== "");
  useQueries({
    queries: pickedServices.map((provider) => ({
      ...modelsQuery(api, provider),
      refetchInterval: false as const,
    })),
  });
  const cast = useDraftCast();
  const session = usePlaySession();
  const { document } = session;
  const defaultsSettled = useFirstRunDefaults(session);
  const kind = outputKindOf(form);
  const sidebarChannel = useCurrentChannel().channelId;
  const { adoptChannel } = session;
  // A fresh draft starts in the channel the sidebar shows, not always the default one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again for each new draft.
  useEffect(() => {
    if (sidebarChannel !== null) adoptChannel?.(sidebarChannel);
  }, [sidebarChannel, adoptChannel, session.activeId, document.channelId]);
  const origin = useTemplateOrigin(document.templateSource);
  const choices = templateLibrary(
    document.librarySnapshot,
    prompts.data?.prompts ?? [],
    entries.data?.entries ?? [],
  );
  const batchItems = document.variants.map(({ id, ...item }) => ({ ...item, key: id }));
  const subtitleUploading = session.fontUploading || document.fontUpload !== null;
  // What the server marked when it refused the draft: a template deleted since it was
  // picked, or a rule the browser's copy could not see.
  const refused = session.review.fields;
  const [adding, setAdding] = useState(false);
  const [variantOpen, setVariantOpen] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  // Set once a run started from this page: it is on its way to the project, so nothing is
  // picked for the next draft from here.
  const leaving = useRef(false);
  const narrow = useNarrow();
  const phone = usePhone();
  const summaryOpen = session.section === "review";
  const coversKey = useCoversKey(root, reviewHeading, summaryOpen);
  const seen = useSeenFields(session.activeId, () => setVariantOpen(null));
  const start = (): void => {
    seen.press();
    void session.startRun();
  };

  const update = (patch: Partial<PlayFormState>): void => {
    setForm((current) => {
      const next = { ...current, ...patch };
      return { ...next, subtitles: subtitlesFor(next.subtitles, next.sources) };
    });
    // A refusal stands until the form changes; the next press asks the server again.
    session.invalidateReview(true);
  };

  // This run's own silence gap when one was typed, else the one Settings has; text that is not
  // a number reaches the rule as NaN, which it refuses in place.
  const settingsGap = settings.data?.silenceGapSeconds ?? 3;
  const typedGap = document.form.silenceGapSeconds?.trim() ?? "";
  const input = {
    form,
    prompts: choices.prompts,
    entries: choices.entries,
    silenceGapSeconds: typedGap === "" ? settingsGap : Number(typedGap),
  };
  const { fields, result, blocker: admissionBlocker } = admission(input);
  const origins = keywordOrigins(input);
  const topics = topicKeywords(form.title).filter((name) =>
    fields.some((field) => field.name === name),
  );

  const blocker = subtitleUploading
    ? { field: "subtitles.fontUpload", hint: "Wait for the caption font to finish uploading first" }
    : admissionBlocker;

  useEffect(() => {
    if (!session.review.created) return;
    const created = session.takeCreated();
    const id = created?.projectIds[0];
    if (!id) return;
    leaving.current = true;
    tutorialEvent({ type: "project-created", id });
    onCreated(id);
  }, [session.review.created, session.takeCreated, tutorialEvent, onCreated]);

  const errors = result.ok ? refused : [...result.fields, ...refused];
  usePlayTutorial({
    form,
    errors,
    prompts: choices.prompts,
    keywords: fields.length,
    fontUploading: subtitleUploading,
    ready: blocker === undefined && !session.review.starting,
  });

  // The row the text model sits in: the section of the first thing that needs it.
  const llmRow = llmUsesOf(form, choices.entries, choices.prompts)[0]?.section ?? "article";
  // Pauses and checks open in their row like every other part of the run, never the drawer.
  const target = (field: string): { readonly section: PlaySection; readonly field: string } => {
    const checkpoint = checkpointTarget(field, form);
    if (checkpoint !== undefined) return { section: "content", field: checkpoint.field };
    return playFieldTarget(field, form, batchItems, choices.entries, choices.prompts);
  };
  const problem = fieldProblems({
    form,
    errors,
    refused,
    own: result.ok ? [] : result.fields,
    seen,
    canonical: (field) => target(field).field,
  });
  const revealField = (field: string): void => {
    const found = target(field);
    seen.touch(field, found.field);
    // Another video's keywords open in their own side panel, over the form rather than the
    // summary.
    void session.navigate(
      found.field.startsWith("items.") ? "content" : found.section,
      found.field,
    );
  };

  const loaded =
    defaultsSettled &&
    [providers, prompts, entries, voices, settings].every(
      (query) => query.isSuccess || query.isError,
    );
  const paused = tutorial?.active === true || leaving.current;
  const starter = useStarterPick(paused);
  const starterComing = starter.coming;
  // Until the lists and the found services are in, and while the starter template is on its
  // way, nothing is said to be missing: no row turns red over what is about to be filled in,
  // and the hint under the button says it is checking.
  const settling = !loaded || starterComing;

  // Everything that stops the Make button, once: the rows, the hint under the button and the
  // summary drawer all read this list.
  const providerList = providers.data?.providers ?? [];
  const missing = setupProblems({
    form,
    errors,
    refused,
    topics,
    llmRow,
    blocker,
    readinessFirst: readinessProblems(form, choices.entries, providerList, llmRow),
    providers: providerList,
  }).map((one) => voiceToAdd(one, form.audio.provider, providerList, voices.data?.voices));
  const problems = settling ? [] : missing;
  const rowProblem = (row: SetupRowId): SetupProblem | undefined =>
    problems.find((one) => one.row === row);
  // With no article prompt saved at all (the welcome skipped), the next thing to do is not to
  // write one: a starter template brings its prompts, so the hint under the button sends the
  // person to Start from, which offers the starters. The Article row still says what it lacks.
  const addableStarters = useAddableStarters();
  const writingPrompts = choices.prompts.some(
    (prompt) => prompt.kind === "article" || prompt.kind === "script",
  );
  const next = problems[0];
  const hintProblems: readonly SetupProblem[] =
    next?.field === "articlePrompt" && !writingPrompts && addableStarters.length > 0
      ? [
          { ...next, field: "template", hint: "Pick a starter template first" },
          ...problems.slice(1),
        ]
      : problems;
  const topicField = topics[0] === undefined ? "title" : `values.${topics[0]}`;
  const onFix = (fix: SetupProblem): void => {
    if (fix.field === "template") {
      if (root.current) focusPlayField(root.current, "template");
      return;
    }
    revealField(fix.field);
  };

  // A part of the run that has nothing to set for this video is not a row at all: the
  // keywords when no prompt asks for one, the channel with only one channel.
  const channelCount = channels.data?.length ?? 0;
  const keywordsToSet =
    fields.length > topics.length ||
    (topics.length > 0 && !/^\s*\{\{[^{}]+\}\}\s*$/.test(form.title));
  const rowsOpen = useOpenRows({
    root,
    heading,
    reviewHeading,
    session,
    settled: loaded && !starterComing,
    touring: tutorial?.active === true,
    rowsShown: (open) =>
      setupRows.filter((row) => {
        const flagged = rowProblem(row.id) !== undefined;
        if (row.id === "title" && !keywordsToSet) return flagged;
        if (row.id === "channel" && channelCount < 2) return flagged;
        // With Article Off nothing is narrated, so the Narration row leaves Create.
        if (row.id === "narration" && form.sources.article === "off") return flagged;
        return rowShown(row.id, kind, { problem: flagged, open: open.has(row.id) });
      }),
    flagged: (row) => rowProblem(row) !== undefined,
    topics,
    llmRow,
    variants: document.variants,
    variantOpen,
    openVariant: setVariantOpen,
  });
  const visibleRows = rowsOpen.rows;

  const openSummary = (): void => {
    void session.navigate("review");
  };

  const onPickFiles = (kind: UploadSlot, files: readonly File[]): void => {
    session.invalidateReview(true);
    void session.attach(kind, files);
  };
  const onRemoveFile = (kind: UploadSlot, key: string): void => {
    setForm((current) => withoutUpload(current, kind, key));
  };

  // Nothing on this screen can be picked from a list that failed to arrive, so the failure
  // is said once, in the rail beside a save failure's.
  const loadError = [providers, prompts, entries, voices, settings].find(
    (query) => query.error !== null,
  )?.error?.message;
  const saveProblem = session.error ? `Your draft wasn't saved. ${session.error}` : loadError;

  const controls = {
    form,
    providers: providerList,
    prompts: choices.prompts,
    voices: voices.data?.voices ?? [],
    silenceGapSeconds: settings.data?.silenceGapSeconds ?? 3,
    problem,
    update,
    onPickFiles,
    onRemoveFile,
    onReattachFile: (kind: UploadSlot, key: string, file: File) => {
      void session.attach(kind, [file], key);
    },
  };

  const template = templates.data?.find((one) => one.id === document.templateSource?.id);
  const channelId =
    document.channelId ?? (template === undefined ? defaultChannelId : channelOfTemplate(template));
  const reviews = Object.values(document.form.reviews?.stages ?? {}).filter(
    (stage) => stage.mode !== "off",
  ).length;
  const summaryContext = {
    providers: providerList,
    voices: voices.data?.voices ?? [],
    keywords: fields.map((field) => field.name),
    topics,
    channel: channels.data?.find((one) => one.id === channelId)?.name,
    brandKit: document.form.useBrandKit !== false,
    fontName: fonts.data?.fonts.find((font) => font.id === form.subtitles.fontId)?.name,
    reviews,
    kind,
    modelName: (provider: string, model: string) => {
      const listed = cache.getQueryData<ProviderModels>(modelsKey(provider));
      return listed === undefined ? null : listed.models.find((one) => one.id === model)?.name;
    },
  };
  const editors = setupEditors({
    controls,
    entries: choices.entries,
    kind,
    fields,
    origins,
    topics,
    onKeyword: revealField,
  });
  const originOf = rowOrigins(document, origin, template, providerList);
  const rows: readonly SetupListRow[] = visibleRows.map((row) => ({
    id: row.id,
    label: rowLabel(row.id, kind),
    summary: rowSummary(row.id, form, summaryContext),
    problem: rowProblem(row.id)?.text,
    origin: originOf(row.id),
    editor: editors[row.id],
  }));
  const pendingUpload = pendingReviewUpload(document, session.view);
  const canStart =
    !session.review.starting &&
    (session.review.uncertain ||
      (session.review.valid &&
        !session.review.pending &&
        hintProblems.length === 0 &&
        !pendingUpload));
  usePlayCommands({
    title: titleShown(form.title, form.values),
    videos: document.variants.length + 1,
    startTitle: startLabel(session.review, document),
    canStart,
    start,
    fixNext: () => {
      if (hintProblems[0]) onFix(hintProblems[0]);
    },
    addTopic: () => setAdding(true),
    saveTemplate: () => setSaving(true),
    openSummary,
    pickTemplate: () => {
      if (root.current) focusPlayField(root.current, "template");
    },
  });
  const { preview, previewLine } = runPreview(form, document, cast, summaryContext.fontName);

  return (
    <div
      ref={root}
      {...seen.handlers}
      data-play-grid="true"
      className="min-w-0 max-[767px]:[&_button]:min-h-11 max-[767px]:[&_input:not([type=checkbox])]:min-h-11 max-[767px]:[&_select]:min-h-11 max-[767px]:[&_summary]:min-h-11"
    >
      <CreateHeader heading={heading} phone={phone} onSaveTemplate={() => setSaving(true)} />
      <Workspace
        className="sl-workspace--play"
        aside={
          <StartRail
            problems={hintProblems}
            saveProblem={saveProblem}
            onStart={start}
            onFix={onFix}
            onWholeSetup={openSummary}
            preview={preview}
            previewLine={previewLine}
            keyHere={!phone}
          />
        }
        asideLabel="Length, cost and the Make button"
      >
        <OutputPicker
          form={form}
          update={update}
          // Choosing what to make folds away the open rows that work doesn't use; changing a
          // stage inside a row never folds the row being edited.
          onPicked={(picked) =>
            rowsOpen.keepOpen((row) => rowShown(row, picked, { problem: false, open: false }))
          }
        />
        <div data-tour="play-options" className="flex min-w-0 flex-col gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-2">
            <TemplateField
              fresh={starter.fresh}
              onTried={starter.onTried}
              onError={setTemplateError}
            />
            <ChannelFor />
          </div>
          <TopicFields topics={topics} problem={problem} />
          <MoreVideos
            topics={topics}
            keywordNames={fields.map((field) => field.name)}
            origins={origins}
            problem={problem}
            adding={adding}
            onAdding={setAdding}
            open={variantOpen}
            onOpen={setVariantOpen}
          />
        </div>
        <SeenBefore topics={topics} />
        {templateError ? <Callout tone="danger" title={templateError} /> : null}
        <SetupList rows={rows} open={rowsOpen.open} onChange={rowsOpen.setRow} busy={settling} />
        <StartFromPicture />
      </Workspace>
      <Drawer
        open={summaryOpen}
        title="Everything this run will do"
        headingRef={reviewHeading}
        // Beside the rail where there is room, so the Make button and the estimate stay in
        // view (styles/shell.css places it); where it covers the button (narrow windows), with
        // the button in its foot.
        className="min-[1024px]:right-[var(--play-drawer-right)]"
        // Closing it goes back to the form as it was: no row opens.
        onClose={() => {
          void session.navigate("content" satisfies PlaySection, undefined, { reveal: false });
        }}
        {...(narrow || coversKey
          ? { footer: <MakeButton problems={hintProblems} onStart={start} onFix={onFix} /> }
          : {})}
      >
        <ReviewSection
          fields={fields}
          topicField={topicField}
          problems={problems}
          onFix={onFix}
          onReveal={revealField}
        />
      </Drawer>
      {phone ? <MakeBar problems={hintProblems} onStart={start} onFix={onFix} /> : null}
      <SaveTemplateDialog open={saving} onClose={() => setSaving(false)} />
      {visibleRows.map((row) => (
        <RowCommand
          key={row.id}
          id={row.id}
          label={rowLabel(row.id, kind)}
          onOpen={rowsOpen.setRow}
        />
      ))}
    </div>
  );
}

// The title as the run will have it, for the command palette: the keywords filled in, or
// "Untitled" while one is still empty.
function titleShown(title: string, values: Readonly<Record<string, string>>): string {
  const filled = Object.fromEntries(Object.entries(values).filter(([, value]) => value.trim()));
  const shown = render(title, filled).trim();
  return shown === "" || /\{\{[^{}]*\}\}/.test(shown) ? "Untitled" : shown;
}
