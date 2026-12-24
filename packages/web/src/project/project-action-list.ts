import type { ProjectListing } from "@app/slices/admission/model.js";
import { designsTitle } from "@/designs/project-designs";
import { isReadyToUpload } from "@/home/ready";
import type { ProjectAction } from "@/project/header";
import type { ProjectDialog } from "./project-dialogs.js";
import type { RevisionController } from "./revision-controller-types.js";

// Everything else that can be done to the project, in words in the status column. The sample
// is read-only: the line under the title row says so, and only its own copy offers the edits.
export function projectActionList({
  listing,
  sample,
  uploadReady,
  running,
  outdated,
  revisioned,
  channelCount,
  designCount,
  pending,
  controller,
  markUploaded,
  openDialog,
}: {
  // The project's row in the list, which knows whether it was marked uploaded.
  readonly listing: ProjectListing | undefined;
  readonly sample: boolean;
  readonly uploadReady: boolean;
  readonly running: boolean;
  readonly outdated: boolean;
  // An older project has no saved versions: nothing to rename or save as a template from.
  readonly revisioned: boolean;
  readonly channelCount: number;
  readonly designCount: number | undefined;
  readonly pending: boolean;
  readonly controller: RevisionController;
  readonly markUploaded: (mark: boolean) => void;
  readonly openDialog: (dialog: ProjectDialog) => void;
}): readonly ProjectAction[] {
  const ready = listing !== undefined && !sample && isReadyToUpload(listing) && uploadReady;
  return [
    ...(ready
      ? [{ id: "uploaded", label: "Mark uploaded", run: () => markUploaded(true) }]
      : listing?.uploadedAt !== null && listing?.uploadedAt !== undefined && !sample
        ? [
            {
              id: "uploaded",
              label: "Mark not uploaded",
              run: () => markUploaded(false),
            },
          ]
        : []),
    // Only with outdated outputs: then what is made again is chosen file by file. Not while a
    // settings draft is open or a change is being saved: it reviews the saved version.
    ...(!outdated || controller.busy
      ? []
      : [
          {
            id: "rebuild",
            label: "Choose what to make again…",
            run: () => controller.review({ kind: "allAffected" }),
          },
        ]),
    // The title is the first setting: Rename opens the settings there, the field in focus.
    ...(sample || !revisioned
      ? []
      : [
          {
            id: "rename",
            label: "Rename…",
            run: () => controller.requestEdit({ section: "title", change: (edit) => edit }),
          },
          { id: "template", label: "Save as template…", run: () => openDialog("template") },
        ]),
    ...(sample || channelCount < 2
      ? []
      : [{ id: "channel", label: "Move to channel…", run: () => openDialog("move") }]),
    ...(sample
      ? []
      : [
          {
            id: "designs",
            label:
              designCount === undefined || designCount === 0
                ? `${designsTitle}…`
                : `${designsTitle} (${String(designCount)})…`,
            run: () => openDialog("designs"),
          },
        ]),
    // While the run goes it is cancelled first; deleting comes after.
    running
      ? {
          id: "cancel",
          label: "Cancel the run…",
          run: () => openDialog("cancel"),
          disabledReason: pending ? "Working on the last press" : undefined,
          apart: true,
        }
      : { id: "delete", label: "Delete project…", run: () => openDialog("delete"), apart: true },
  ];
}
