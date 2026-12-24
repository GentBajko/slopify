import { errorText } from "@app/kernel/errors.js";
import type { RevisionEdit } from "@app/slices/revisions/model.js";
import { captionCues } from "@app/slices/subtitles/captions.js";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { useApp } from "@/app-context";
import { Button } from "@/components/kit/button";
import { ThumbnailCountPicker } from "@/play/thumbnail-count";
import { withContent } from "@/project/change-setting";
import { promptsQuery } from "@/queries";
import { CaptionEditor } from "./caption-editor.js";
import { EditImagePrompts } from "./edit-image-prompts.js";
import { EditImageScale, EditImageScenes } from "./edit-sound-and-scale.js";
import { ImageEditor } from "./image-editor.js";
import { NarrationEditor } from "./narration-editor.js";
import { useAudition } from "./review-audition.js";
import { thumbnailProblem } from "./review-thumbnail.js";
import { revisionFileUrl } from "./revision-api.js";
import { captionNarrationDuration } from "./revision-caption-duration.js";
import { RevisionReference } from "./revision-reference.js";
import { ThumbnailFiles } from "./revision-thumbnail-files.js";
import { RevisionUpload } from "./revision-upload.js";
import type { EditorProps, EditSection } from "./revision-workspace.js";

const timing = z.object({
  words: z
    .array(
      z.object({
        text: z.string().trim().min(1),
        start: z.number().finite().nonnegative(),
        end: z.number().finite().positive(),
        confidence: z.number().optional(),
        // Who says the word on a multi-voice run; the cue made from it keeps it.
        speaker: z.string().min(1).optional(),
      }),
    )
    .min(1),
});

// These are the draft inputs that can replace the retained narration timeline. Title,
// image and subtitle style edits do not invalidate that timeline.
function narrationIdentity(edit: RevisionEdit): string {
  const { config, content } = edit;
  return JSON.stringify({
    source: config.sources.audio,
    audio: content.provided.audio,
    uploads:
      edit.uploads?.filter(
        (row) =>
          row.destination.kind === "narration" ||
          (row.destination.kind === "provided" && row.destination.stage === "audio"),
      ) ?? [],
    // Captions are timed against the whole timeline, lead-in included.
    edge: config.edgeSilenceSeconds,
    ...(config.sources.audio !== "generate"
      ? {}
      : {
          choice: config.audio,
          chunking: config.chunking,
          article: content.articleMarkdown ?? config.provided.article,
          articleSource: config.sources.article,
          renderedArticle: config.rendered.article,
          intro: config.intro,
          outro: config.outro,
          renderedIntro: config.rendered.intro,
          renderedOutro: config.rendered.outro,
          gap: config.silenceGapSeconds,
          overrides: content.narrationOverrides,
          regenerate: edit.regenerate?.filter((key) => /^(audio:|article:|entry:)/.test(key)) ?? [],
        }),
  });
}

export function RevisionContentEditors({
  view,
  edit,
  fields,
  onChange,
  onPending,
  section,
}: EditorProps): import("react").ReactElement {
  const { api } = useApp();
  const prompts = useQuery(promptsQuery(api)).data?.prompts ?? [];
  const identity = narrationIdentity(edit);
  const currentNarration =
    edit.config.sources.audio !== "off" &&
    identity ===
      narrationIdentity({ config: view.revision.config, content: view.revision.content });
  const fingerprint = view.revision.fingerprints["subtitles:timing"];
  const duration = currentNarration ? captionNarrationDuration(view) : undefined;
  const ready = duration !== undefined && fingerprint !== undefined && fingerprint !== "";
  const latest = useRef({ edit, onChange, revisionId: view.revision.id, identity });
  latest.current = { edit, onChange, revisionId: view.revision.id, identity };
  const pendingCallback = useRef(onPending);
  pendingCallback.current = onPending;
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | undefined>();
  const [thumbnailRefused, setThumbnailRefused] = useState<string | undefined>();
  const audition = useAudition(view);
  const operation = useRef<AbortController | undefined>(undefined);
  const mounted = useRef(true);
  const mark = useCallback((key: string, active: boolean): void => {
    if (!mounted.current) return;
    setPending((current) => {
      if (current.has(key) === active) return current;
      const next = new Set(current);
      if (active) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  useEffect(() => {
    pendingCallback.current(pending.size > 0);
  }, [pending]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      operation.current?.abort();
      pendingCallback.current(false);
    };
  }, []);
  useEffect(() => {
    const revisionId = view.revision.id;
    return () => {
      if (latest.current.revisionId !== revisionId || latest.current.identity !== identity)
        operation.current?.abort();
    };
  }, [view.revision.id, identity]);

  function emit(next: RevisionEdit): void {
    const change = latest.current.onChange;
    latest.current = { ...latest.current, edit: next, identity: narrationIdentity(next) };
    change(next);
  }

  async function loadCues(): Promise<void> {
    if (operation.current !== undefined) return;
    const controller = new AbortController();
    operation.current = controller;
    const before = latest.current;
    mark("captions:load", true);
    setError(undefined);
    try {
      const record = view.outputs.find(
        (one) =>
          one.selected &&
          one.state === "ready" &&
          one.output.role === "subtitle_words" &&
          one.available,
      );
      if (!ready || duration === undefined || fingerprint === undefined || record === undefined)
        throw new Error(
          "Captions can't be edited until the current narration has finished and its caption timing is ready.",
        );
      const response = await api.fetch(
        revisionFileUrl(api, view.revision.projectId, view.revision.id, record.recordId),
        { signal: controller.signal },
      );
      if (!response.ok)
        throw new Error(
          "The caption timing file couldn't be read. Reload the page and try again; if it still fails, make the video again from the Video section, which times the captions again.",
        );
      const saved = timing.parse(await response.json());
      let previous = 0;
      for (const word of saved.words) {
        if (word.start < previous || word.end <= word.start || word.end > duration)
          throw new Error(
            "The saved caption timing doesn't match the current narration. Make the video again from the Video section, which times the captions again.",
          );
        previous = word.end;
      }
      const cues = captionCues(saved.words).map((cue) => ({ ...cue, id: crypto.randomUUID() }));
      const current = latest.current;
      if (
        !mounted.current ||
        controller.signal.aborted ||
        current.revisionId !== before.revisionId ||
        current.identity !== before.identity ||
        current.edit.content.subtitleCues !== before.edit.content.subtitleCues
      )
        return;
      emit({
        ...current.edit,
        content: { ...current.edit.content, subtitleCues: { audioFingerprint: fingerprint, cues } },
      });
    } catch (failure) {
      if (mounted.current && !controller.signal.aborted) setError(errorText(failure));
    } finally {
      if (operation.current === controller) operation.current = undefined;
      mark("captions:load", false);
    }
  }
  const captions = edit.content.subtitleCues;
  const shows = (part: EditSection) => section === undefined || section === part;
  // A file the person supplied for a stage, replaced in that stage's section.
  const provided = (stage: "audio" | "thumbnail") =>
    edit.config.sources[stage] !== "provide" ? null : (
      <RevisionUpload
        label={stage === "audio" ? "Replace provided narration" : "Replace provided thumbnail"}
        kind={stage}
        onPending={(active) => mark(`provided:${stage}`, active)}
        onReady={(file) => {
          const current = latest.current;
          if (current.edit.config.sources[stage] !== "provide") return;
          if (stage === "thumbnail") {
            // Checked against where it goes: YouTube Studio's thumbnail field.
            const refused = thumbnailProblem(file.bytes);
            setThumbnailRefused(refused);
            if (refused !== undefined) return;
          }
          emit({
            ...current.edit,
            uploads: [
              ...(current.edit.uploads ?? []).filter(
                (one) => one.destination.kind !== "provided" || one.destination.stage !== stage,
              ),
              { stagedFileId: file.id, destination: { kind: "provided", stage } },
            ],
          });
        }}
      />
    );
  return (
    <div className="space-y-5">
      {audition.element}
      <section aria-label="Image list" hidden={!shows("images")} className="space-y-6">
        <EditImagePrompts
          edit={edit}
          saved={view.revision.config.imagePrompts}
          prompts={prompts}
          problem={(field) =>
            fields.find((one) => one.field === field || one.field === `config.${field}`)?.message
          }
          onChange={emit}
        />
        <EditImageScale
          edit={edit}
          problem={(field) =>
            fields.find((one) => one.field === field || one.field === `config.${field}`)?.message
          }
          onChange={emit}
        />
        <EditImageScenes edit={edit} onChange={emit} />
        <RevisionReference
          edit={edit}
          prompts={prompts}
          problem={(field) =>
            fields.find((one) => one.field === field || one.field === `content.${field}`)?.message
          }
          getEdit={() => latest.current.edit}
          onChange={emit}
          onPending={(active) => mark("provided:reference", active)}
        />
        <ImageEditor
          getEdit={() => latest.current.edit}
          view={view}
          edit={edit}
          onChange={emit}
          onPending={mark}
        />
      </section>
      <section aria-label="Narration text" hidden={!shows("narration")} className="space-y-5">
        {provided("audio")}
        {edit.config.sources.audio === "generate" ? (
          <NarrationEditor
            getEdit={() => latest.current.edit}
            view={view}
            edit={edit}
            onChange={emit}
            onPending={mark}
          />
        ) : null}
      </section>
      <section aria-label="Thumbnail files" hidden={!shows("outputs")} className="space-y-5">
        {edit.config.sources.thumbnail === "from_prompt" ||
        edit.config.sources.thumbnail === "prompt_by_llm" ? (
          // One leaves the setting out, so a project that never had it keeps its config.
          <ThumbnailCountPicker
            value={edit.config.thumbnailCount === 3 ? 3 : 1}
            onPick={(count) => {
              const { thumbnailCount: _dropped, ...config } = latest.current.edit.config;
              emit({
                ...latest.current.edit,
                config: count === 3 ? { ...config, thumbnailCount: 3 } : config,
              });
            }}
          />
        ) : null}
        <ThumbnailFiles
          edit={edit}
          getEdit={() => latest.current.edit}
          onChange={emit}
          onPending={mark}
        />
        {provided("thumbnail")}
        {thumbnailRefused === undefined ? null : (
          <p role="alert" className="text-small text-danger">
            {thumbnailRefused}
          </p>
        )}
      </section>
      {error === undefined ? null : (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      <section aria-label="Caption text" hidden={!shows("captions")} className="space-y-5">
        {!ready ? (
          <p>
            Captions can be edited once the current narration has finished and its caption timing is
            ready.
          </p>
        ) : null}
        {captions === undefined ? (
          <Button
            type="button"
            disabled={!ready || pending.has("captions:load")}
            onClick={() => void loadCues()}
          >
            Edit existing caption cues
          </Button>
        ) : (
          <>
            {captions.audioFingerprint !== fingerprint ? (
              <p>
                These caption edits belong to an earlier narration. Review their text and timing
                against the current narration, then apply your corrections and save the project.
              </p>
            ) : null}
            {ready && duration !== undefined ? (
              <CaptionEditor
                key={`${view.revision.id}:${fingerprint}`}
                audition={audition}
                cues={captions.cues}
                duration={duration}
                onPending={(active) => mark("captions:dirty", active)}
                onChange={(cues) => {
                  const current = latest.current;
                  const saved = current.edit.content.subtitleCues;
                  if (saved !== undefined)
                    emit({
                      ...current.edit,
                      content: { ...current.edit.content, subtitleCues: { ...saved, cues } },
                    });
                }}
              />
            ) : null}
            <Button
              type="button"
              onClick={() => emit(withContent(edit, { subtitleCues: undefined }))}
            >
              Discard caption edits
            </Button>
          </>
        )}
      </section>
    </div>
  );
}
