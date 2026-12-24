import type { FieldError } from "@app/slices/admission/rules.js";
import type { Prompt } from "@app/slices/library/model.js";
import type { PlayFormState, Upload } from "@/play/state";
import { useTutorialProgress } from "@/tutorial/context";

// Tells the guided tour which parts of the form are answered.
// Completion follows the same field rules as the Make button, with selected prompts checked
// against the loaded library and pending uploads kept incomplete.
export function usePlayTutorial({
  form,
  errors,
  prompts,
  keywords,
  fontUploading,
  ready,
}: {
  readonly form: PlayFormState;
  readonly errors: readonly FieldError[];
  readonly prompts: readonly Prompt[];
  readonly keywords: number;
  readonly fontUploading: boolean;
  readonly ready: boolean;
}): void {
  const clear = (...prefixes: readonly string[]): boolean =>
    !errors.some((error) =>
      prefixes.some((prefix) => error.field === prefix || error.field.startsWith(`${prefix}.`)),
    );
  const promptExists = (kind: "article" | "image", name: string): boolean =>
    prompts.some((prompt) => prompt.kind === kind && prompt.name === name);
  const uploadReady = (upload: Upload | undefined): boolean =>
    upload?.file !== undefined && upload.error === undefined;
  useTutorialProgress({
    playArticleReady:
      clear("sources.article", "articlePrompt", "provided.article") &&
      (form.sources.article === "provide" || promptExists("article", form.articlePrompt)),
    playAudioReady:
      form.sources.audio === "off" ||
      (clear("sources.audio", "audio", "provided.audio") &&
        (form.sources.audio !== "provide" || uploadReady(form.provided.audio))),
    playImagesReady:
      form.sources.images === "off" ||
      (clear("sources.images", "images", "imagePrompts", "provided.images") &&
        (form.sources.images === "provide"
          ? form.provided.images.every(uploadReady)
          : form.imagePrompts.every((prompt) => promptExists("image", prompt.name)))),
    playVideoReady: clear("sources.video"),
    playSubtitlesReady: clear("subtitles") && !fontUploading,
    playOptionsReady: clear("title", "format", "llm", "intro", "outro"),
    playHasKeywords: keywords > 0,
    playKeywordsReady: clear("values"),
    playReady: ready,
  });
}
