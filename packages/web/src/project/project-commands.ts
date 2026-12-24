import type { ProjectSummary, Stage } from "@app/slices/admission/model.js";
import { useCommand } from "@/components/kit/command-palette";
import { useToast } from "@/components/kit/toast";
import { copyText } from "@/lib/clipboard";
import { intents, useIntent } from "@/lib/intents";
import { shortcuts } from "@/lib/shortcuts";
import type { outdatedGroups, SectionId } from "@/project/next-action";
import type { useNextAction } from "@/project/next-action-view";
import type { ProjectDialog } from "./project-dialogs.js";
import type { RevisionController } from "./revision-controller-types.js";
import type { ProjectActions as ProjectActionRunner } from "./use-actions.js";

// Every project action in the command palette (Ctrl+K), named for its result.
export function useProjectCommands({
  projectId,
  summary,
  stages,
  next,
  controller,
  actions,
  groups,
  sample,
  uploadReady,
  openSection,
  openDialog,
}: {
  readonly projectId: string;
  // Undefined, like the stages, until the project has loaded.
  readonly summary: ProjectSummary | undefined;
  readonly stages: readonly Stage[] | undefined;
  readonly next: ReturnType<typeof useNextAction>;
  readonly controller: RevisionController;
  readonly actions: ProjectActionRunner;
  readonly groups: ReturnType<typeof outdatedGroups>;
  readonly sample: boolean;
  readonly uploadReady: boolean;
  readonly openSection: (section: SectionId) => void;
  readonly openDialog: (dialog: ProjectDialog) => void;
}): void {
  const notify = useToast();
  const title = summary?.title ?? "";
  const intent = next.next?.action;
  useCommand({
    id: "project.next",
    title: intent?.label ?? "Show the project's next action",
    group: "This project",
    context: title,
    keywords: ["next", "continue", "resume", "approve", "retry"],
    shortcut: shortcuts.nextAction,
    run: () => {
      if (intent === undefined)
        notify("This project has no next action right now: nothing waits on you.", "info");
      // Softening is charged and asks first, which only its button does.
      else if (intent.intent.kind === "soften")
        notify("Soften and retry asks first: press it at the top of the project.");
      else next.run(intent.intent);
    },
  });
  // "Regenerate image 3 in Cleopatra" run from another screen opens the Images section; the
  // images body then asks to regenerate the image (`project/regenerate-by-number.tsx`).
  useIntent(
    intents.showImages(projectId),
    () => {
      const stage = stages?.find((one) => one.kind === "images");
      if (stage === undefined || stage.state === "skipped")
        notify(
          `${title} makes no slideshow images, so there is no image to make again. To add them, open Edit settings in this project and choose how its images are made.`,
          "error",
        );
      else openSection("images");
    },
    stages !== undefined,
  );
  useCommand({
    id: "project.pause",
    title: summary?.status === "paused" ? "Continue the run" : "Pause the run",
    group: "This project",
    context: title,
    keywords: ["pause", "resume", "continue", "stop"],
    run: () => actions.run({ kind: summary?.status === "paused" ? "resume" : "pause" }),
  });
  useCommand({
    id: "project.prepare-upload",
    title: "Copy for YouTube Studio",
    group: "This project",
    context: title,
    keywords: ["youtube", "studio", "upload", "publish", "prepare"],
    run: () => {
      if (uploadReady) openDialog("upload");
      else notify("Copy for YouTube Studio opens once the video has been made.", "info");
    },
  });
  useCommand({
    id: "project.settings",
    title: "Edit settings",
    group: "This project",
    context: title,
    keywords: ["edit", "settings", "prompts", "providers", "channel"],
    run: () => openSection("settings"),
  });
  useCommand({
    id: "project.rebuild-review",
    title: "Choose what to make again",
    group: "This project",
    context: title,
    keywords: ["rebuild", "review", "remake", "again", "outdated", "affected"],
    run: () => controller.review({ kind: "allAffected" }),
  });
  useCommand({
    id: "project.template",
    title: "Save as template",
    group: "This project",
    context: title,
    keywords: ["template", "reuse"],
    run: () => openDialog("template"),
  });
  useCommand({
    id: "project.cancel",
    title: "Cancel the run",
    group: "This project",
    context: title,
    keywords: ["cancel", "stop"],
    run: () => openDialog("cancel"),
  });
  useCommand({
    id: "project.copy-id",
    title: "Copy project ID",
    group: "This project",
    context: title,
    keywords: ["id", "bug", "script", "api"],
    run: () => copyProjectId(projectId, notify),
  });
  useCommand({
    id: "project.remake-1",
    title: groups[0]?.label ?? "Make the outdated files again",
    group: "This project",
    context: title,
    keywords: ["remake", "outdated", "rebuild"],
    run: () => {
      const first = groups[0];
      if (first === undefined) notify("Nothing is outdated in this project.", "info");
      else controller.review({ kind: "selected", workKeys: first.workKeys }, { autoStart: true });
    },
  });
  useCommand({
    id: "project.remake-all",
    title: "Make everything outdated again",
    group: "This project",
    context: title,
    keywords: ["remake", "outdated", "rebuild", "all"],
    run: () => {
      const keysToMake = [...new Set(groups.flatMap((group) => group.workKeys))];
      if (keysToMake.length === 0) notify("Nothing is outdated in this project.", "info");
      else controller.review({ kind: "selected", workKeys: keysToMake }, { autoStart: true });
    },
  });
  useCommand({
    id: "project.copy",
    title: "Make my own copy",
    group: "This project",
    context: title,
    keywords: ["sample", "copy", "duplicate"],
    run: () =>
      sample
        ? next.run({ kind: "copy-sample" })
        : notify("Only the sample project is copied this way.", "info"),
  });
}

// For a bug report, or a script that talks to /api/projects/<id>.
export function copyProjectId(
  projectId: string,
  notify: (message: string, tone?: "success" | "info") => void,
): void {
  void copyText(projectId).then((copied) =>
    notify(
      copied
        ? `Copied the project ID ${projectId}.`
        : `The browser blocked copying. The project ID is ${projectId}.`,
      copied ? "success" : "info",
    ),
  );
}
