import { useCommand } from "@/components/kit/command-palette";
import { plural } from "@/lib/format";
import { shortcuts } from "@/lib/shortcuts";
import type { SetupRowId } from "@/play/setup-rows";

// Every Create action in the command palette (Ctrl+K).
export function usePlayCommands({
  title,
  videos,
  startTitle,
  canStart,
  start,
  fixNext,
  addTopic,
  saveTemplate,
  openSummary,
  pickTemplate,
}: {
  readonly title: string;
  readonly videos: number;
  // The Make button's own words.
  readonly startTitle: string;
  readonly canStart: boolean;
  readonly start: () => void;
  // Goes to the first thing that stops the start.
  readonly fixNext: () => void;
  readonly addTopic: () => void;
  readonly saveTemplate: () => void;
  readonly openSummary: () => void;
  readonly pickTemplate: () => void;
}): void {
  useCommand({
    id: "play.start",
    title: startTitle,
    group: "Create",
    context: title,
    keywords: ["start", "queue", "run", "make", "go"],
    run: () => {
      if (canStart) start();
      else fixNext();
    },
  });
  useCommand({
    id: "play.add-topic",
    title: "Add another topic",
    group: "Create",
    context: plural(videos, "video"),
    keywords: ["more videos", "variation", "batch", "queue"],
    run: addTopic,
  });
  useCommand({
    id: "play.save-template",
    title: "Save as template",
    group: "Create",
    keywords: ["template", "setup", "reuse"],
    run: saveTemplate,
  });
  useCommand({
    id: "play.review",
    title: "See everything this run will do",
    group: "Create",
    keywords: ["summary", "review", "prompt", "check"],
    // Bound by the palette's provider, from a field too: the label and the key are one.
    shortcut: shortcuts.reviewSetup,
    run: openSummary,
  });
  useCommand({
    id: "play.template",
    title: "Pick what to start from",
    group: "Create",
    keywords: ["template", "setup", "starter"],
    run: pickTemplate,
  });
}

// "Change narration" and the rest in the command palette, one per setup row.
export function RowCommand({
  id,
  label,
  onOpen,
}: {
  readonly id: SetupRowId;
  readonly label: string;
  readonly onOpen: (row: SetupRowId, open: boolean) => void;
}): null {
  useCommand({
    id: `play.row.${id}`,
    title: `Change ${label.toLowerCase()}`,
    group: "Create",
    keywords: ["open", "edit", "section", label],
    run: () => onOpen(id, true),
  });
  return null;
}
