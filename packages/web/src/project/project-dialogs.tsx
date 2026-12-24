import type { ProjectSummary } from "@app/slices/admission/model.js";
import { type ReactElement, useState } from "react";
import { ConfirmDialog } from "@/components/kit/dialog";
import { ProjectDesigns } from "@/designs/project-designs";
import { confirmationFor } from "@/project/confirmations";
import { MoveToChannel } from "@/project/move-channel";
import { SaveProjectTemplate } from "@/project/save-template";
import { PrepareUploadDrawer } from "@/studio/prepare-upload";

export type ProjectDialog = "upload" | "template" | "move" | "designs" | "cancel" | "delete";

export interface Dialogs {
  readonly shown: (dialog: ProjectDialog) => boolean;
  readonly open: (dialog: ProjectDialog) => void;
  readonly close: (dialog: ProjectDialog) => void;
}

// Which of the page's drawers and dialogs are open.
export function useDialogs(): Dialogs {
  const [open, setOpen] = useState<ReadonlySet<ProjectDialog>>(new Set());
  return {
    shown: (dialog) => open.has(dialog),
    open: (dialog) => setOpen((now) => new Set([...now, dialog])),
    close: (dialog) => setOpen((now) => new Set([...now].filter((one) => one !== dialog))),
  };
}

// Everything a project action opens over the page.
export function ProjectDialogs({
  project,
  revisionId,
  dialogs,
  pending,
  onCancelRun,
  deleting,
  onDelete,
}: {
  readonly project: ProjectSummary;
  readonly revisionId: string | null;
  readonly dialogs: Dialogs;
  // An action of the project is still being sent.
  readonly pending: boolean;
  readonly onCancelRun: () => void;
  readonly deleting: boolean;
  readonly onDelete: () => void;
}): ReactElement {
  const projectId = project.id;
  const cancelCopy = confirmationFor({ kind: "cancel" });
  return (
    <>
      {dialogs.shown("upload") ? (
        <PrepareUploadDrawer projectId={projectId} onClose={() => dialogs.close("upload")} />
      ) : null}
      <ProjectDesigns
        projectId={projectId}
        open={dialogs.shown("designs")}
        onClose={() => dialogs.close("designs")}
      />
      <MoveToChannel
        projectId={projectId}
        title={project.title}
        open={dialogs.shown("move")}
        onClose={() => dialogs.close("move")}
      />
      <SaveProjectTemplate
        projectId={projectId}
        revisionId={revisionId}
        title={project.title}
        open={dialogs.shown("template")}
        onClose={() => dialogs.close("template")}
      />
      <ConfirmDialog
        open={dialogs.shown("cancel")}
        title={cancelCopy.title}
        consequence={cancelCopy.consequence}
        confirmLabel={cancelCopy.verb}
        cancelLabel={cancelCopy.dismiss}
        pending={pending}
        onConfirm={() => {
          dialogs.close("cancel");
          onCancelRun();
        }}
        onCancel={() => dialogs.close("cancel")}
      />
      <ConfirmDialog
        open={dialogs.shown("delete")}
        title={`Delete "${project.title}"?`}
        // Settings → Trash puts it back, or removes the rows and the folder for good.
        consequence="Moves the project to the trash for 30 days. Undo brings it back, or restore it later in Settings → Trash."
        confirmLabel="Delete project"
        cancelLabel="Keep it"
        pending={deleting}
        onConfirm={onDelete}
        onCancel={() => dialogs.close("delete")}
      />
    </>
  );
}
