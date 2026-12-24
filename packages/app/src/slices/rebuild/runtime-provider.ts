import { basename } from "node:path";
import type { AudioPreviewStore } from "../../kernel/audio-preview.js";
import { internalError } from "../../kernel/errors.js";
import type { LlmImage, Message } from "../../kernel/ports/llm.js";
import { editSettings } from "../../kernel/ports/settings-places.js";
import type { StageContext } from "../../kernel/runner/index.js";
import type { LlmAnswer, StageProviders } from "../../kernel/runner/providers.js";
import type { StageRunResult } from "../../kernel/runner/work.js";
import { referenceKey, thumbnailVariant } from "../admission/model.js";
import { plainText } from "../article/plain.js";
import { withoutProductionNote } from "../article/production-note.js";
import { splitEndMatter } from "../article/split.js";
import { checkAppearance } from "../images/appearance.js";
import { checkScenes, sceneCountOf } from "../images/scenes.js";
import { checkDigest } from "../keywords/digest.js";
import { spokenPassage } from "../narration/describe.js";
import { observeNarration } from "../narration/live.js";
import { validatePreparation } from "../narration/preparation.js";
import { prepareRequests } from "../narration/steering.js";
import { chaptersFrom } from "../research/planner.js";
import { sourcedAnswer } from "../research/synthesis.js";
import { imageReviewers } from "../reviews/model.js";
import type { RevisionDeps } from "../revisions/model.js";
import { checkPost, postText } from "../social/post-prompt.js";
import { discardPreparedAssets, writeAsset } from "../storage/assets.js";
import { outputPath } from "../storage/layout.js";
import type { RecordEvent } from "../telemetry/model.js";
import { probeDurationMs } from "../video/ffmpeg.js";
import { parseAttribution } from "../voices/attribution.js";
import { parseScript } from "../voices/script.js";
import { imageAppearanceKey } from "./recipe-appearance.js";
import { digestKey } from "./recipe-digest.js";
import { imageScenesKey, thumbnailScenesKey } from "./recipe-scenes.js";
import { executeArticleRequests } from "./runtime-article.js";
import { imageCall } from "./runtime-image.js";
import { frozenInstructions } from "./runtime-instructions.js";
import { articlePicture } from "./runtime-pictures.js";
import {
  executionPlan,
  executionView,
  workCatalogue,
  workCatalogueIfSaved,
} from "./runtime-plan.js";
import { preparedResult, preparedTexts, publishResult } from "./runtime-publication.js";
import { clearSoftening, softenedPrompt, softeningRequested, softenMessages } from "./soften.js";
import { pieceAlreadyDone, type WorkPiece } from "./work-records.js";

export interface ProviderExecutionDeps extends RevisionDeps {
  readonly ffmpeg?: string | undefined;
  readonly audioPreviews?: AudioPreviewStore | undefined;
  readonly count?: RecordEvent | undefined;
}

export async function executeProviderRecipe(
  deps: ProviderExecutionDeps,
  context: StageContext,
  providers: StageProviders,
  piece: WorkPiece,
): Promise<StageRunResult> {
  if (pieceAlreadyDone(deps.db, context.work.workId, piece.id)) return "done";
  const input = piece.input;
  const wrapped = providers.forPiece(piece.id);
  if (input.kind === "llm") {
    // A described figure's own picture, when the project has it and the model can look.
    const picture = describedPicture(deps, context, input);
    const answer =
      piece.key === "article:body"
        ? await executeArticleRequests(deps, context, providers, piece)
        : await wrapped.llm({
            provider: input.provider,
            model: input.model,
            ...(input.thinking === null ? {} : { thinking: input.thinking }),
            thinkingConfig: input.thinkingConfig,
            messages: picture === undefined ? input.messages : withPicture(input.messages),
            ...(picture === undefined ? {} : { images: [picture] }),
            documents: input.documents,
            webSearch: input.webSearch,
            previewLabel: piece.key,
            check: (value) =>
              checkAnswer(piece, value) ?? checkPreparation(deps, context, piece, value),
          });
    if (!answer.ok) return "held";
    await publishText(deps, context, piece, answer.value);
    const segment =
      piece.key === "entry:intro:text"
        ? "intro"
        : piece.key === "entry:outro:text"
          ? "outro"
          : undefined;
    deps.count?.(
      "stage.completed",
      {
        stage: context.work.kind,
        provider: input.provider,
        model: input.model,
        ...(segment === undefined ? {} : { segment }),
        tokensIn: answer.value.usage?.inputTokens ?? 0,
        tokensOut: answer.value.usage?.outputTokens ?? 0,
      },
      context.work.projectId,
    );
    return "done";
  }
  if (input.kind === "tts") {
    const spoken = await wrapped.tts(
      {
        provider: input.provider,
        model: input.model,
        voiceId: input.voice,
        text: input.text,
        ...(input.dialogue === undefined
          ? {}
          : {
              dialogue: input.dialogue.map((line) => ({ voiceId: line.voice, text: line.text })),
            }),
      },
      observeNarration(
        deps.audioPreviews,
        context.work.projectId,
        piece.id,
        narrationLabel(deps, context, piece),
        { revisionId: context.work.revisionId, workId: context.work.workId, workPieceId: piece.id },
      ),
    );
    if (!spoken.ok) return "held";
    const asset = writeAsset(deps, context.work.projectId, "narration.mp3", spoken.value.bytes);
    try {
      const durationMs =
        deps.count === undefined
          ? undefined
          : deps.measureAudio !== undefined
            ? await deps.measureAudio(
                outputPath(deps.paths, context.work.projectId, asset.path),
                context.signal,
              )
            : deps.ffmpeg === undefined
              ? undefined
              : await probeDurationMs(
                  deps.ffmpeg,
                  outputPath(deps.paths, context.work.projectId, asset.path),
                  context.signal,
                  deps.log,
                );
      await publishResult(
        deps,
        context,
        piece,
        [],
        {
          text: input.text,
          ...(input.spokenText === undefined ? {} : { spokenText: input.spokenText }),
          logicalKey: input.logicalKey,
          logicalText: input.logicalText,
          segment: input.segment,
          provider: input.provider,
          model: input.model,
          voice: input.voice,
          ...(durationMs === undefined ? {} : { durationMs }),
        },
        asset,
      );
      context.emit({
        type: "narration.piece",
        projectId: context.work.projectId,
        key: piece.key,
        durationMs: durationMs ?? null,
        revisionId: context.work.revisionId,
        workId: context.work.workId,
        workPieceId: piece.id,
      });
      deps.count?.(
        "stage.completed",
        {
          stage: "audio",
          segment: input.segment,
          provider: input.provider,
          model: input.model,
          ...(durationMs === undefined ? {} : { audioSeconds: durationMs / 1000 }),
        },
        context.work.projectId,
      );
    } finally {
      discardPreparedAssets(deps, [asset]);
    }
    return "done";
  }
  if (input.kind === "image") {
    const view = executionView(deps, context.work.projectId, context.work.revisionId);
    const index = piece.key.startsWith("image:")
      ? (view?.revision.content.imageOrder.indexOf(piece.key.slice(6)) ?? 0) + 1
      : undefined;
    // Which thumbnail this is (1-3), or undefined for any other image.
    const variant = thumbnailVariant(piece.key);
    const label =
      variant !== undefined
        ? variant === 1
          ? "Thumbnail"
          : `Thumbnail ${String(variant)}`
        : piece.key === referenceKey
          ? "Establishing image"
          : index === undefined
            ? "Image"
            : `Image ${String(index)}`;
    const drawn = await drawPicture(deps, context, wrapped, piece, input, label, "image");
    if (drawn === "held") return "held";
    const { asset, prompt } = drawn;
    const output = preparedResult(
      deps,
      context,
      piece,
      variant !== undefined ? "thumbnail" : piece.key === referenceKey ? "reference" : "image",
      asset,
      null,
      {
        prompt,
        provider: input.provider,
        model: input.model,
        ...(index === undefined ? {} : { index }),
        // The second and third thumbnails carry their number; the first keeps the meta a
        // thumbnail always had.
        ...(variant === undefined || variant === 1 ? {} : { index: variant }),
      },
    );
    await publishResult(deps, context, piece, [output], { prompt }, asset);
    // The frame names the output and its place, not the row or the file behind them, so the
    // open page refetches on it rather than painting from it (`web/src/events.ts`); a run of
    // 240 images coalesces those refetches there, so every image still sends its own frame.
    context.emit({
      type: "image.landed",
      projectId: context.work.projectId,
      outputId: output.output.id,
      // Thumbnails and the establishing image have no place in the image order; the page
      // refetches on any of them just the same.
      index: index ?? 0,
      revisionId: context.work.revisionId,
      workId: context.work.workId,
      workPieceId: piece.id,
    });
    if (drawn.softened) clearSoftening(deps.db, context.work.projectId, [piece.key]);
    deps.count?.(
      "stage.completed",
      {
        stage: context.work.kind,
        provider: input.provider,
        model: input.model,
        ...(variant !== undefined ? { thumbnails: 1 } : { images: 1 }),
      },
      context.work.projectId,
    );
    return "done";
  }
  throw new Error(internalError("this step has no provider request to run"));
}

// Soften and retry (`soften.ts`): the project's AI model rewords a refused image prompt
// before the image is drawn again. Undefined when nobody asked, or the project has no model.
async function softenIfAsked(
  deps: ProviderExecutionDeps,
  context: StageContext,
  providers: StageProviders,
  piece: WorkPiece,
  prompt: string,
  label: string,
): Promise<string | "held" | undefined> {
  if (!softeningRequested(deps.db, context.work.projectId, piece.key)) return undefined;
  const llm = executionView(deps, context.work.projectId, context.work.revisionId)?.revision.config
    .llm;
  if (llm === undefined) return undefined;
  const answer = await providers.llm({
    provider: llm.provider,
    model: llm.model,
    ...(llm.thinking === undefined ? {} : { thinking: llm.thinking }),
    messages: softenMessages(prompt),
    previewLabel: `${label}: softened prompt`,
    check: (value) =>
      softenedPrompt(value.text) === ""
        ? `The AI model sent back an empty prompt while softening it. Use Soften and retry again, or reword the prompt yourself in ${editSettings.images}.`
        : undefined,
  });
  return answer.ok ? softenedPrompt(answer.value.text) : "held";
}

// Draws a step's picture and keeps the file, from the prompt as written or as softened. Held
// while the provider can't draw it now.
export async function drawPicture(
  deps: ProviderExecutionDeps,
  context: StageContext,
  providers: StageProviders,
  piece: WorkPiece,
  input: Extract<WorkPiece["input"], { readonly kind: "image" }>,
  label: string,
  filename: string,
): Promise<
  | "held"
  | {
      readonly asset: ReturnType<typeof writeAsset>;
      readonly prompt: string;
      readonly softened: boolean;
    }
> {
  const { projectId } = context.work;
  const softened = await softenIfAsked(deps, context, providers, piece, input.prompt, label);
  if (softened === "held") return "held";
  const prompt = softened ?? input.prompt;
  const made = await providers.image(imageCall(deps, projectId, { ...input, prompt }, label));
  if (!made.ok) return "held";
  const { mime, bytes } = made.value;
  const extension = mime === "image/jpeg" ? "jpg" : "png";
  return {
    asset: writeAsset(deps, projectId, `${filename}.${extension}`, bytes),
    prompt,
    softened: softened !== undefined,
  };
}

function checkAnswer(piece: WorkPiece, answer: LlmAnswer): string | undefined {
  if (answer.text.trim() === "")
    return `The AI model sent back an empty answer. Use Try again; if it keeps happening, choose another model in ${editSettings.writer}.`;
  if (piece.input.kind === "llm" && piece.input.describe !== undefined)
    return spokenPassage(answer.text) === ""
      ? `The AI model's description had no words a narrator could say. Use Try again; if it keeps happening, choose another model in ${editSettings.writer}, or turn off Describe tables and figures in ${editSettings.narration}.`
      : undefined;
  // Scenes from the article: one scene per image, as many as the request lists.
  if (
    (piece.key.startsWith(imageScenesKey) || piece.key === thumbnailScenesKey) &&
    piece.input.kind === "llm"
  ) {
    const checked = checkScenes(answer.text, sceneCountOf(piece.input.messages) ?? 0);
    return checked.ok ? undefined : checked.reason;
  }
  // The looks it looked up: at least the video's subject.
  if (piece.key === imageAppearanceKey && piece.input.kind === "llm") {
    const checked = checkAppearance(answer.text);
    return checked.ok ? undefined : checked.reason;
  }
  // The keyword digest: every part written.
  if (piece.key === digestKey && piece.input.kind === "llm") {
    const checked = checkDigest(answer.text);
    return checked.ok ? undefined : checked.reason;
  }
  // A post for another site: within its limit.
  if (piece.input.kind === "llm" && piece.input.social !== undefined)
    return checkPost(answer.text, piece.input.social);
  if (piece.key === "research:planner")
    return chaptersFrom(answer.text).length === 0
      ? `The AI model's research plan listed no chapters, so research could not go on. Use Try again; if it keeps happening, choose another model in ${editSettings.writer}.`
      : undefined;
  if (piece.key === "research:notes" || piece.key.startsWith("research:chapter:"))
    return sourcedAnswer(piece.key, answer.text);
  // A speaker split that loses or adds words is asked for again rather than narrated.
  if (piece.input.kind === "llm" && piece.input.script?.attribute === true) {
    const checked = parseAttribution(
      answer.text,
      attributionSource(piece.input.messages),
      piece.input.script.speakers,
    );
    return checked.ok ? undefined : checked.reason;
  }
  // A conversation adapted from the article is a rewrite: it has to read as a script.
  if (piece.key === "script:attribute" && piece.input.kind === "llm" && piece.input.script) {
    const checked = parseScript(answer.text, piece.input.script.speakers);
    return checked.ok
      ? undefined
      : `The conversation the AI model wrote can't be read as a script: ${checked.reason}`;
  }
  return undefined;
}
function attributionSource(messages: readonly { readonly content: string }[]): string {
  return messages.at(-1)?.content ?? "";
}
async function publishText(
  deps: RevisionDeps,
  context: StageContext,
  piece: WorkPiece,
  answer: LlmAnswer,
): Promise<void> {
  if (
    (piece.key.startsWith(imageScenesKey) || piece.key === thumbnailScenesKey) &&
    piece.input.kind === "llm"
  ) {
    const checked = checkScenes(answer.text, sceneCountOf(piece.input.messages) ?? 0);
    if (!checked.ok) throw new Error(checked.reason);
    await publishResult(
      deps,
      context,
      piece,
      preparedTexts(deps, context, piece, [
        ["instructions", "instructions.md", frozenInstructions(deps, context, piece)],
      ]),
      {
        scenes: checked.scenes,
        ...(checked.details === undefined ? {} : { details: checked.details }),
        text: answer.text,
      },
    );
    return;
  }
  if (piece.key === imageAppearanceKey && piece.input.kind === "llm") {
    const checked = checkAppearance(answer.text);
    if (!checked.ok) throw new Error(checked.reason);
    await publishResult(
      deps,
      context,
      piece,
      preparedTexts(deps, context, piece, [
        ["instructions", "instructions.md", frozenInstructions(deps, context, piece)],
      ]),
      { appearance: checked.appearance, text: answer.text },
    );
    return;
  }
  if (piece.input.kind === "llm" && piece.input.social !== undefined) {
    const target = piece.input.social;
    const problem = checkPost(answer.text, target);
    if (problem !== undefined) throw new Error(problem);
    const text = postText(answer.text);
    const asset = writeAsset(
      deps,
      context.work.projectId,
      `post-${target.platform}.txt`,
      Buffer.from(text),
    );
    let outputs: ReturnType<typeof preparedResult>[];
    try {
      outputs = [
        preparedResult(deps, context, piece, "social_post", asset, null, {
          platform: target.platform,
        }),
      ];
    } catch (error) {
      discardPreparedAssets(deps, [asset]);
      throw error;
    }
    await publishResult(deps, context, piece, outputs, { text });
    return;
  }
  if (piece.key === digestKey && piece.input.kind === "llm") {
    const checked = checkDigest(answer.text);
    if (!checked.ok) throw new Error(checked.reason);
    await publishResult(
      deps,
      context,
      piece,
      preparedTexts(deps, context, piece, [
        ["instructions", "instructions.md", frozenInstructions(deps, context, piece)],
      ]),
      { digest: checked.digest, text: answer.text },
    );
    return;
  }
  if (piece.input.kind === "llm" && piece.input.preparation !== undefined) {
    const checked = validatePreparation(answer.text, piece.input.preparation.source);
    if (!checked.ok) throw new Error(checked.reason);
    await publishResult(deps, context, piece, [], {
      text: answer.text,
      preparation: piece.input.preparation,
      cues: checked.cues,
      logicalFingerprint: piece.logicalFingerprint ?? piece.fingerprint,
    });
    return;
  }
  if (piece.input.kind === "llm" && piece.input.describe !== undefined) {
    // The passage the narration says, as it says it; nothing to download.
    await publishResult(deps, context, piece, [], { text: spokenPassage(answer.text) });
    return;
  }
  if (piece.key === "article:body") {
    // A line the model wrote about its own work is never narrated.
    const text = withoutProductionNote(answer.text);
    const parts = splitEndMatter(text);
    // A script is read before it is kept: one the narration could not speak fails here, with
    // the line to fix, rather than at the narration.
    if (piece.input.kind === "llm" && piece.input.script !== undefined) {
      const checked = parseScript(parts.body, piece.input.script.speakers);
      if (!checked.ok)
        throw new Error(
          `The AI model's script can't be read: ${checked.reason} Try again to have it written again, or fix it in ${editSettings.article}.`,
        );
    }
    await publishResult(
      deps,
      context,
      piece,
      preparedTexts(deps, context, piece, [
        ["instructions", "instructions.md", frozenInstructions(deps, context, piece)],
        ["article_md", "article.md", text],
        ["article_txt", "article.txt", plainText(parts.body)],
        ...(parts.sources ? [["sources", "sources.md", parts.sources] as const] : []),
        ...(parts.glossary ? [["glossary", "glossary.md", parts.glossary] as const] : []),
      ]),
      { text },
    );
    return;
  }
  if (piece.key === "script:attribute") {
    await publishResult(
      deps,
      context,
      piece,
      preparedTexts(deps, context, piece, [["script_md", "script.md", answer.text]]),
      { text: answer.text },
    );
    return;
  }
  if (piece.key === "research:notes") {
    await publishResult(
      deps,
      context,
      piece,
      preparedTexts(deps, context, piece, [
        ["notes", "notes.md", answer.text],
        ["instructions", "instructions.md", frozenInstructions(deps, context, piece)],
      ]),
      { text: answer.text },
    );
    return;
  }
  if (piece.key === "research:planner") {
    await publishResult(deps, context, piece, [], { outline: chaptersFrom(answer.text) });
    return;
  }
  if (piece.key.startsWith("research:chapter:")) {
    const view = executionView(deps, context.work.projectId, context.work.revisionId);
    const planner = view?.pieces.find((row) => row.selected && row.key === "research:planner");
    const outline: unknown = JSON.parse(planner?.piece.payload ?? "{}");
    const titles =
      typeof outline === "object" &&
      outline !== null &&
      "outline" in outline &&
      Array.isArray(outline.outline)
        ? outline.outline
        : [];
    const title: unknown = titles[Number(piece.key.split(":").at(-1)) - 1];
    if (typeof title !== "string")
      throw new Error(internalError("a research chapter has no title in the research plan"));
    const asset = writeAsset(
      deps,
      context.work.projectId,
      `research-${piece.key.split(":").at(-1)}.md`,
      Buffer.from(answer.text),
    );
    await publishResult(deps, context, piece, [], { title, notes: answer.text }, asset);
    return;
  }
  // The intro and outro are spoken too, so a note about the work goes from them as well.
  const spoken =
    piece.key === "entry:intro:text" || piece.key === "entry:outro:text"
      ? withoutProductionNote(answer.text)
      : answer.text;
  await publishResult(
    deps,
    context,
    piece,
    preparedTexts(deps, context, piece, [
      ["instructions", "instructions.md", frozenInstructions(deps, context, piece)],
    ]),
    { text: spoken, prompt: spoken },
  );
}

function narrationLabel(deps: RevisionDeps, context: StageContext, piece: WorkPiece): string {
  if (piece.input.kind !== "tts") return "Narration";
  const name =
    piece.input.segment === "body" ? "Body" : piece.input.segment === "intro" ? "Intro" : "Outro";
  const view = executionView(deps, context.work.projectId, context.work.revisionId);
  const catalogue = workCatalogueIfSaved(deps.db, context.work.workId);
  if (view === undefined || catalogue === undefined) return name;
  const segment = piece.input.segment;
  const parts = executionPlan(deps, view, catalogue).recipes.filter(
    (recipe) => recipe.input.kind === "tts" && recipe.input.segment === segment,
  );
  const index = parts.findIndex((recipe) => recipe.key === piece.key);
  return parts.length > 1 && index >= 0 ? `${name} part ${index + 1} of ${parts.length}` : name;
}

function checkPreparation(
  deps: RevisionDeps,
  context: StageContext,
  piece: WorkPiece,
  answer: LlmAnswer,
): string | undefined {
  if (piece.input.kind !== "llm" || piece.input.preparation === undefined) return undefined;
  const source = piece.input.preparation.source;
  const checked = validatePreparation(answer.text, source);
  if (!checked.ok) return checked.reason;
  const model = workCatalogue(deps.db, context.work.workId).tts.find(
    (model) => model.provider === "inworld" && model.id === "inworld-tts-2",
  );
  const prepared = prepareRequests(source, checked.cues, model?.tts.maxCharacters ?? 4000);
  return prepared.ok ? undefined : prepared.reason;
}

// A described figure's own picture (`runtime-pictures.ts`), sent only to a text provider that
// looks at pictures (`reviews/model.ts`). Otherwise the figure is described from its caption
// and alt text alone.
function describedPicture(
  deps: RevisionDeps,
  context: StageContext,
  input: Extract<WorkPiece["input"], { kind: "llm" }>,
): LlmImage | undefined {
  const named = input.describe?.image;
  if (named === undefined || !imageReviewers.includes(input.provider)) return undefined;
  const view = executionView(deps, context.work.projectId, context.work.revisionId);
  const path = view === undefined ? undefined : articlePicture(deps, view, named);
  return path === undefined ? undefined : { path, name: basename(path) };
}

function withPicture(messages: readonly Message[]): readonly Message[] {
  const last = messages.findLastIndex((message) => message.role === "user");
  return messages.map((message, index) =>
    index === last
      ? {
          ...message,
          content: `${message.content}\n\nThe picture itself is attached: look at it before you answer.`,
        }
      : message,
  );
}
