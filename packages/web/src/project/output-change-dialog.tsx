import type { ReactElement } from "react";
import { ConfirmDialog } from "@/components/kit/dialog";
import { confirmationFor } from "./confirmations.js";
import type { useOutputChange } from "./output-change.js";

// Asks before one picture is made again or deleted, with what it costs and what it outdates.
export function OutputChangeDialog({
  change,
  outputId,
  thumbnail = false,
  pending,
}: {
  readonly change: ReturnType<typeof useOutputChange>;
  // Undefined while the picture isn't made yet, when there is nothing to ask about.
  readonly outputId: string | undefined;
  readonly thumbnail?: boolean;
  readonly pending: boolean;
}): ReactElement {
  const copy =
    change.asking === undefined || outputId === undefined
      ? undefined
      : confirmationFor({
          kind: change.asking,
          outputId,
          now: change.now,
          thumbnail,
          noVideo: change.noVideo,
          price: change.price,
        });
  const deleting = change.asking === "delete-image";
  return (
    <ConfirmDialog
      open={change.asking !== undefined}
      tone={deleting ? "destructive" : "primary"}
      title={copy?.title ?? ""}
      consequence={copy?.consequence ?? ""}
      confirmLabel={deleting ? "Delete the image" : (copy?.verb ?? "")}
      cancelLabel="Keep it"
      pending={pending}
      onConfirm={change.confirm}
      onCancel={change.dismiss}
    />
  );
}
