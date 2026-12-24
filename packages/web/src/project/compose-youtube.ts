import { chapterNotice, fitChapters } from "@app/slices/youtube/chapters.js";
import { composeDescription, type DescriptionFields } from "@app/slices/youtube/edits.js";
import {
  hashtagNote,
  youtubeDescriptionProblem,
  youtubeTitleProblem,
} from "@app/slices/youtube/model.js";
import { fillPlaceholders, linkKey } from "@app/slices/youtube/placeholders.js";
import { splitTags } from "./youtube-field.js";
// Everything the YouTube section shows and copies, from its fields as they stand: placeholders
// filled, chapters as YouTube takes them, and what YouTube would refuse.
export function composeYoutube(
  shown: DescriptionFields,
  links: Parameters<typeof fillPlaceholders>[1],
  // The finished video's length; null while there is none.
  durationMs: number | null,
  written: boolean,
) {
  // The chapters as YouTube will take them (`slices/youtube/chapters.ts`): shown and copied
  // fitted, with a note saying what changed; the stored text and the person's edit stay as
  // they are, so editing starts from what was written.
  const fitted = fitChapters(shown.chapters, durationMs === null ? undefined : durationMs / 1000);
  const adjusted = chapterNotice(fitted.adjustments);
  const composed = composeDescription({ ...shown, chapters: fitted.text });
  const filledDescription = fillPlaceholders(composed, links);
  const filledTags = fillPlaceholders(shown.tags, links);
  const filledComment = fillPlaceholders(shown.pinnedComment, links);
  const unknown = [
    ...filledDescription.unknown,
    ...filledTags.unknown,
    ...filledComment.unknown,
  ].filter((name, index, all) => all.findIndex((one) => linkKey(one) === linkKey(name)) === index);
  const tagList = splitTags(filledTags.text);
  // A description written before pinned comments existed has none until it is written again.
  const commented = filledComment.text.trim() !== "";
  const titleList = shown.titles
    .split("\n")
    .map((one) => one.trim())
    .filter((one) => one !== "");
  const titleProblem = titleList.map(youtubeTitleProblem).find((one) => one !== undefined);
  const descriptionProblem = written
    ? youtubeDescriptionProblem(filledDescription.text)
    : undefined;
  const hashtagLine = hashtagNote(shown.hashtags);
  return {
    filledDescription,
    filledTags,
    filledComment,
    adjusted,
    // Placeholders no link is saved for.
    unknown,
    tagList,
    commented,
    titleList,
    titleProblem,
    descriptionProblem,
    hashtagLine,
  };
}
