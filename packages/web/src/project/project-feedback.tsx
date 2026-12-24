import type { ReactElement } from "react";
import { Button } from "@/components/kit/button";
import { Callout } from "@/components/kit/callout";
import { RevisionFeedback } from "@/project/revision-feedback";
import type { RevisionController } from "./revision-controller-types.js";
import type { ProjectActions as ProjectActionRunner } from "./use-actions.js";

// What the last press on the page led to, said under the title row.
export function projectFeedback(
  actions: ProjectActionRunner,
  controller: RevisionController,
  settingsShown: boolean,
): ReactElement | undefined {
  // A refused press that belongs to the whole project (a cancel, a pause) is said under the
  // title row.
  const refusal = actions.refusal?.stage === undefined ? actions.refusal : undefined;
  return refusal !== undefined ? (
    <Callout tone="danger" title={refusal.message}>
      <Button variant="quiet" size="small" className="mt-1" onClick={actions.dismissRefusal}>
        Dismiss
      </Button>
    </Callout>
  ) : actions.notice !== undefined ? (
    <p role="status" className="m-0">
      {actions.notice}
    </p>
  ) : controller.preview === undefined &&
    (controller.error || controller.refusal) &&
    !settingsShown ? (
    // A make-again that could not start says why, item by item ("Images: …").
    <RevisionFeedback error={controller.error} refusal={controller.refusal} />
  ) : undefined;
}
