import { stageKinds } from "../../kernel/pipeline.js";
import { plural } from "../../kernel/words.js";
import { type RunConfig, sourceOf } from "../admission/model.js";
import {
  allowedSources,
  articleOffFields,
  edgeSilenceSecondsProblem,
  type FieldError,
  imageSecondsProblem,
  normaliseDraft,
  silenceGapSecondsMax,
  voicesFields,
  zoomPercentProblem,
} from "../admission/rules.js";
import { shortModeFields } from "../admission/short-mode.js";
import { render } from "../admission/substitute.js";
import { keywordUsesOf } from "../keywords/rules.js";
import type {
  ManifestOutput,
  RevisionContent,
  RevisionEdit,
  RevisionManifest,
  RevisionView,
} from "../revisions/model.js";
import { effectiveClips, pickedShortsOf, rangeProblem } from "../shorts/clips.js";
import { buildRecipes } from "./recipe-build.js";
import { type RecipeContext, type ResolvedWorkRecipe, selectedReference } from "./recipe-model.js";
import { shortsPickKey } from "./recipe-shorts.js";
import { keywordBodies, validateRecipeInputs } from "./recipe-validation.js";
import { finishedShorts, keepChosen, movedShorts, withKeep } from "./shorts-keep-save.js";

export type RevisionPlanResult =
  | {
      readonly ok: true;
      readonly config: RunConfig;
      readonly content: RevisionContent;
      readonly fingerprints: Readonly<Record<string, string>>;
      readonly manifest: RevisionManifest;
      readonly baseFingerprints: Readonly<Record<string, string>>;
      readonly recipes: readonly ResolvedWorkRecipe[];
      // Kept shorts that change number in this save (from, to): their upload records follow.
      readonly shortMoves: readonly (readonly [number, number])[];
    }
  | { readonly ok: false; readonly fields: readonly FieldError[] };
// A range set by hand for a short is checked against the pick it was set on, while that is
// still the project's pick; one left from an earlier pick no longer applies and is ignored.
function shortRangeFields(
  base: RevisionView,
  config: RunConfig,
  content: RevisionContent,
): readonly FieldError[] {
  const ranges = content.shortsRanges;
  const shorts = config.shorts;
  if (ranges === undefined || shorts?.enabled !== true) return [];
  const row = base.pieces.find(
    (one) => one.key === "shorts:pick" && one.selected && one.piece.state === "done",
  );
  const picked = pickedShortsOf(row?.piece.payload);
  if (row === undefined || picked === undefined) return [];
  const current = Object.fromEntries(
    Object.entries(ranges).filter(([, range]) => range.pick === row.fingerprint),
  );
  const clips = effectiveClips(picked, current, row.fingerprint, shorts);
  return Object.entries(current).flatMap(([number, range]) => {
    const message = rangeProblem(picked, Number(number), range.first, range.last, shorts, clips);
    return message === undefined ? [] : [{ field: `content.shortsRanges.${number}`, message }];
  });
}

export function normalizeArticleIntent(base: RevisionView, edit: RevisionEdit): RevisionContent {
  const restart =
    edit.regenerate?.includes("article:body") === true ||
    (base.revision.config.sources.article !== "generate" &&
      edit.config.sources.article === "generate");
  const submittedText =
    edit.content.articleEdited === true ||
    edit.content.articleMarkdown !== base.revision.content.articleMarkdown;
  const changed = submittedText && edit.content.articleMarkdown !== base.articleMarkdown;
  const { picturesArticle: _submitted, ...content } = edit.content;
  const pictures = restart ? undefined : picturesArticleOf(base, edit, changed);
  return {
    ...content,
    ...(pictures === undefined ? {} : { picturesArticle: pictures }),
    articleEdited: restart
      ? false
      : changed
        ? true
        : (base.revision.content.articleEdited ?? false),
  };
}

// The steps that are made from the article: each image's scene, the looks, the thumbnails'
// scenes, the keyword digest, the thumbnail prompt and an intro or outro the AI model writes
// from it.
export const pictureWorkKeys = [
  "images:scenes",
  "thumbnail:scenes",
  "article:digest",
  "images:appearance",
  "thumbnail:prompt",
  "entry:intro:text",
  "entry:outro:text",
] as const;

// An article edited by hand keeps the pictures already drawn, and an intro or outro already
// written: the version remembers the article they were made from and those steps go on reading it, until the edit asks for them again or
// the article is written anew. Before any picture is drawn there is nothing to keep.
function picturesArticleOf(
  base: RevisionView,
  edit: RevisionEdit,
  changed: boolean,
): string | undefined {
  const keys: readonly string[] = pictureWorkKeys;
  if (edit.regenerate?.some((key) => keys.includes(key)) === true) return undefined;
  const kept = base.revision.content.picturesArticle;
  if (kept !== undefined) return kept;
  if (!changed || base.articleMarkdown === null) return undefined;
  const drawn =
    base.pieces.some(
      (row) => row.selected && keys.includes(row.key) && row.piece.state === "done",
    ) ||
    base.outputs.some((row) => row.selected && keys.includes(row.workKey) && row.state === "ready");
  return drawn ? base.articleMarkdown : undefined;
}
// A save's plan. Shorts already finished are kept when the edit would pick them again (a new
// count, intro or narration moving the timing), unless the edit asks for new moments (Pick
// new moments) or chose its own keep list (Edit project → Shorts): `shorts/keep.ts`.
export function planRevision(
  base: RevisionView,
  edit: RevisionEdit,
  prepared: RevisionManifest = { outputs: [], pieces: [] },
  inspected: readonly ManifestOutput[] = [],
): RevisionPlanResult {
  if (edit.regenerate?.includes(shortsPickKey) === true) {
    const { shortsKeep: _dropped, ...content } = edit.content;
    return planEdit(base, { ...edit, content }, prepared, inspected, false);
  }
  if (keepChosen(base, edit) && edit.content.shortsKeep !== undefined) {
    const count = edit.config.shorts?.count ?? 0;
    if (edit.content.shortsKeep.length > count)
      return {
        ok: false,
        fields: [
          {
            field: "content.shortsKeep",
            message: `Tick at most ${plural(count, "short")} to keep, the number of shorts set above.`,
          },
        ],
      };
    // A keep list only says which finished shorts outlast a new pick. An edit that picks
    // nothing again (a new intro or outro, a prompt, a picture) keeps every short as it is,
    // whatever list it sent: one sent with nothing ticked must not drop them all.
    const { shortsKeep: _chosen, ...rest } = edit.content;
    const kept = base.revision.content.shortsKeep;
    const unchosen = planEdit(
      base,
      { ...edit, content: kept === undefined ? rest : { ...rest, shortsKeep: kept } },
      prepared,
      inspected,
      false,
    );
    if (unchosen.ok && !picksAgain(base, unchosen)) return unchosen;
    return planEdit(base, edit, prepared, inspected, true);
  }
  const first = planEdit(base, edit, prepared, inspected, false);
  if (!first.ok) return first;
  if (!picksAgain(base, first)) return first;
  const finished = finishedShorts(base);
  if (finished.length === 0) return first;
  return planEdit(
    base,
    { ...edit, content: { ...edit.content, shortsKeep: finished } },
    prepared,
    inspected,
    true,
  );
}

// Whether a save's plan picks the moments again: its pick is another than the version's
// finished one. Without a finished pick there is nothing to keep.
function picksAgain(
  base: RevisionView,
  plan: Extract<RevisionPlanResult, { readonly ok: true }>,
): boolean {
  const before = base.pieces.find(
    (row) => row.key === shortsPickKey && row.selected && row.piece.state === "done",
  )?.fingerprint;
  const after = plan.fingerprints[shortsPickKey];
  return before !== undefined && after !== undefined && after !== before;
}

function planEdit(
  base: RevisionView,
  edit: RevisionEdit,
  prepared: RevisionManifest,
  inspected: readonly ManifestOutput[],
  keeping: boolean,
): RevisionPlanResult {
  const normal = normalizeImages(normalizeArticleIntent(base, edit));
  // A keep list chosen in this save: kept shorts numbered by their place, their work moved
  // with them.
  const kept =
    keeping && normal.shortsKeep !== undefined
      ? withKeep(normal, normal.shortsKeep, edit.config.shorts?.count ?? normal.shortsKeep.length)
      : undefined;
  const content = kept?.content ?? normal;
  const moves = kept?.moves ?? new Map<number, number>();
  const fields = [
    ...validateRevisionEdit(edit.config, content),
    ...shortModeFields(edit.config),
    ...validateCues(content),
    ...validateRecipeInputs(edit.config, content),
    ...shortRangeFields(base, edit.config, content),
  ];
  if (fields.length > 0) return { ok: false, fields };
  const normalized = normaliseDraft(edit.config);
  const rendered = { ...edit.config.rendered };
  for (const [key, raw] of Object.entries(content.promptTemplates))
    if (raw !== null) rendered[key] = render(raw, normalized.values);
  const config: RunConfig = {
    ...normalized,
    rendered,
    sources: {
      ...normalized.sources,
      images:
        edit.config.sources.images === "off"
          ? "off"
          : content.imageOrder.some((key) => content.imageDefinitions[key]?.source === "generate")
            ? "generate"
            : "provide",
    },
    provided: {
      ...edit.config.provided,
      ...(edit.config.sources.article === "provide"
        ? { article: content.articleMarkdown ?? edit.config.provided.article ?? "" }
        : {}),
    },
  };
  const manifest: RevisionManifest = {
    outputs: base.outputs.filter(selectedReference),
    pieces: base.pieces.filter(selectedReference),
  };
  const carried = movedShorts(manifest, moves);
  const oldContext: RecipeContext = {
    config: base.revision.config,
    content: base.revision.content,
    manifest,
    history: {
      outputs: base.outputs,
      pieces: base.pieces,
      earlierJoins: base.earlierJoins,
      earlierJoinPieces: base.earlierJoinPieces,
    },
    resolved: {
      articleMarkdown: base.articleMarkdown,
      researchNotes: base.revision.config.provided.research ?? null,
    },
  };
  const old = buildRecipes(oldContext);
  const replacementKeys = new Set(prepared.outputs.map((row) => row.workKey));
  const proposedManifest: RevisionManifest = {
    outputs: [
      ...carried.outputs
        .filter((row) => !replacementKeys.has(row.workKey))
        .map(
          (row) =>
            inspected.find((one) => one.slot === row.slot && one.assetId === row.assetId) ?? row,
        ),
      ...prepared.outputs,
    ],
    pieces: [
      ...carried.pieces.filter((row) => !prepared.pieces.some((one) => one.key === row.key)),
      ...prepared.pieces,
    ],
  };
  const proposedContext: RecipeContext = {
    ...oldContext,
    manifest: proposedManifest,
    config,
    content,
    resolved: { ...oldContext.resolved, researchNotes: config.provided.research ?? null },
  };
  const preliminary = buildRecipes(proposedContext);
  const articleChanged =
    old.find((row) => row.key === "article:body")?.fingerprint !==
    preliminary.find((row) => row.key === "article:body")?.fingerprint;
  const draftRecipes =
    config.sources.article === "generate" && !content.articleEdited && articleChanged
      ? buildRecipes({
          ...proposedContext,
          resolved: { ...proposedContext.resolved, articleMarkdown: null },
        })
      : preliminary;
  const changed = new Set(
    draftRecipes
      .filter((row) => old.find((value) => value.key === row.key)?.fingerprint !== row.fingerprint)
      .map((row) => row.key),
  );
  const desired = buildRecipes({
    ...proposedContext,
    manifest: {
      outputs: proposedManifest.outputs.filter(
        (row) => !changed.has(row.workKey) || prepared.outputs.includes(row),
      ),
      pieces: proposedManifest.pieces.filter(
        (row) => !changed.has(row.key) || prepared.pieces.includes(row),
      ),
    },
    resolved: {
      ...proposedContext.resolved,
      articleMarkdown:
        config.sources.article === "generate" && !content.articleEdited && articleChanged
          ? null
          : proposedContext.resolved.articleMarkdown,
    },
  });
  const fingerprints = Object.fromEntries(desired.map((row) => [row.key, row.fingerprint]));
  const outputs = proposedManifest.outputs.map((row) => {
    const next = desired.find((value) => value.key === row.workKey);
    const before = old.find((value) => value.key === row.workKey)?.fingerprint;
    const unchanged =
      next !== undefined && before === next.fingerprint && !staleRender(base, row, before);
    const state =
      next === undefined
        ? row.state
        : prepared.outputs.includes(row) || (unchanged && row.state === "ready")
          ? "ready"
          : row.fingerprint === next.fingerprint
            ? // An outdated result made for exactly this step is current again: an undo
              // or a second edit that lands back on it must not ask for it to be redone.
              row.state === "outdated"
              ? "ready"
              : row.state
            : next.kind === "provided"
              ? "review"
              : "outdated";
    return {
      ...row,
      state,
      fingerprint: state === "ready" && next !== undefined ? next.fingerprint : row.fingerprint,
    };
  });
  return {
    ok: true,
    config,
    content,
    fingerprints,
    manifest: { outputs, pieces: proposedManifest.pieces },
    baseFingerprints: Object.fromEntries(old.map((row) => [row.key, row.fingerprint])),
    recipes: desired,
    shortMoves: [...moves.entries()],
  };
}
// A render a version from an older Slopify never recorded, made for another recipe than the
// one the version asks for: its narration was changed (levelled or softened) since, and saving
// the version again must not take the old file for the new render. Only renders: they are made
// on this computer and nothing paid is made from them.
function staleRender(base: RevisionView, row: ManifestOutput, before: string | undefined): boolean {
  return (
    (row.workKey === "export:video" || /^shorts:\d+:render$/.test(row.workKey)) &&
    base.revision.fingerprints[row.workKey] === undefined &&
    row.fingerprint !== before
  );
}
function normalizeImages(content: RevisionContent): RevisionContent {
  return {
    ...content,
    imageDefinitions: Object.fromEntries(
      Object.entries(content.imageDefinitions).map(([key, value]) => [
        key,
        value.source === "provide" ? { ...value, prompt: null, templateKey: null } : value,
      ]),
    ),
  };
}
export function validateRevisionEdit(
  config: RunConfig,
  content: RevisionContent,
): readonly FieldError[] {
  const fields: FieldError[] = [];
  for (const kind of stageKinds)
    if (!allowedSources[kind].includes(sourceOf(config.sources, kind)))
      fields.push({
        field: `sources.${kind}`,
        message: `The ${kind} stage cannot be set to ${sourceOf(config.sources, kind)}.`,
      });
  if (
    config.sources.images === "provide" &&
    content.imageOrder.some((key) => content.imageDefinitions[key]?.source === "generate")
  )
    fields.push({
      field: "sources.images",
      message: "Replace or remove generated images before choosing Provide.",
    });
  if (config.sources.images !== "off" && content.imageOrder.length === 0)
    fields.push({
      field: "content.imageOrder",
      message:
        "Every image is deleted, so the video has nothing to show. Press Discard changes to get them back, then press Make all images again in the project's Images section. To make the project without pictures, set Images source and Video source to Off in Edit settings instead.",
    });
  if (config.sources.images === "off" && config.sources.video !== "off")
    fields.push({ field: "sources.video", message: "Turn Video off when Images is off." });
  if (
    new Set(content.imageOrder).size !== content.imageOrder.length ||
    content.imageOrder.some((key) => content.imageDefinitions[key] === undefined) ||
    Object.keys(content.imageDefinitions).some((key) => !content.imageOrder.includes(key))
  )
    fields.push({
      field: "content.imageOrder",
      message: "Every image must appear exactly once in the image order.",
    });
  if (config.title.trim() === "" || config.title.length > 200)
    fields.push({ field: "title", message: "A title between 1 and 200 characters is required." });
  if (
    !Number.isFinite(config.silenceGapSeconds) ||
    config.silenceGapSeconds < 0 ||
    config.silenceGapSeconds > silenceGapSecondsMax
  )
    fields.push({
      field: "silenceGapSeconds",
      message: `Use a gap between 0 and ${silenceGapSecondsMax} seconds.`,
    });
  const imageProblem =
    config.sources.video === "off" ? undefined : imageSecondsProblem(config.imageSeconds);
  if (imageProblem !== undefined) fields.push({ field: "imageSeconds", message: imageProblem });
  const zoomProblem =
    config.sources.video === "off" ? undefined : zoomPercentProblem(config.zoomPercent);
  if (zoomProblem !== undefined) fields.push({ field: "zoomPercent", message: zoomProblem });
  const edgeProblem =
    config.sources.audio === "off"
      ? undefined
      : edgeSilenceSecondsProblem(config.edgeSilenceSeconds);
  if (edgeProblem !== undefined) fields.push({ field: "edgeSilenceSeconds", message: edgeProblem });
  if (
    config.sources.article === "generate" &&
    content.articleEdited === true &&
    !content.articleMarkdown?.trim()
  )
    fields.push({ field: "content.articleMarkdown", message: "Enter article text." });
  if (
    config.sources.article === "provide" &&
    !(content.articleMarkdown ?? config.provided.article)?.trim()
  )
    fields.push({ field: "provided.article", message: "Paste the article." });
  fields.push(...articleOffFields(config, keywordUsesOf(keywordBodies(config, content))));
  if (
    config.sources.audio === "off" &&
    config.subtitles !== undefined &&
    config.subtitles.mode !== "off"
  )
    fields.push({ field: "subtitles.mode", message: "Captions need narration audio." });
  fields.push(...voicesFields(config));
  return fields;
}

function validateCues(content: RevisionContent): readonly FieldError[] {
  const cues = content.subtitleCues?.cues;
  if (cues === undefined) return [];
  const fields: FieldError[] = [];
  for (const [index, cue] of cues.entries()) {
    const path = `content.subtitleCues.cues.${index}`;
    if (!cue.text.trim()) fields.push({ field: `${path}.text`, message: "Enter subtitle text." });
    if (!Number.isFinite(cue.start) || cue.start < 0 || cue.start < (cues[index - 1]?.end ?? 0))
      fields.push({ field: `${path}.start`, message: "Cues must be ordered and cannot overlap." });
    if (!Number.isFinite(cue.end) || cue.end <= cue.start)
      fields.push({
        field: `${path}.end`,
        message: "End must follow start.",
      });
  }
  return fields;
}
