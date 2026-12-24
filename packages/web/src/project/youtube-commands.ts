import type { RefObject } from "react";
import { useCommand } from "@/components/kit/command-palette";
import { useToast } from "@/components/kit/toast";
import { shortcuts } from "@/lib/shortcuts";
export interface YoutubeCopies {
  description?: () => void;
  tags?: () => void;
  pinnedComment?: () => void;
}

// Copy description and Copy tags are palette commands too; they copy what is shown here,
// placeholders filled, so they read the latest text when run.
export function useYoutubeCommands(title: string, copyLatest: RefObject<YoutubeCopies>): void {
  const notify = useToast();
  useCommand({
    id: "project.copy-description",
    title: "Copy description",
    group: "This project",
    context: title,
    keywords: ["youtube", "description", "chapters", "clipboard"],
    shortcut: shortcuts.copyDescription,
    run: () =>
      copyLatest.current.description === undefined
        ? notify("The description has not been written yet.", "info")
        : copyLatest.current.description(),
  });
  useCommand({
    id: "project.copy-tags",
    title: "Copy tags",
    group: "This project",
    context: title,
    keywords: ["youtube", "tags", "clipboard"],
    run: () =>
      copyLatest.current.tags === undefined
        ? notify("The tags have not been written yet.", "info")
        : copyLatest.current.tags(),
  });
  useCommand({
    id: "project.copy-pinned-comment",
    title: "Copy pinned comment",
    group: "This project",
    context: title,
    keywords: ["youtube", "comment", "pin", "clipboard"],
    run: () =>
      copyLatest.current.pinnedComment === undefined
        ? notify("The pinned comment has not been written yet.", "info")
        : copyLatest.current.pinnedComment(),
  });
}
