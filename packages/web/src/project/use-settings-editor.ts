import { useEffect, useRef } from "react";
import type { RevisionController } from "./revision-controller-types.js";

// The settings view opens straight into the editor.
export function useSettingsEditor(settingsShown: boolean, controller: RevisionController): void {
  const opened = useRef(false);
  const hadDraft = useRef(false);
  useEffect(() => {
    if (!settingsShown) {
      opened.current = false;
      return;
    }
    // Once per visit: a draft already open counts.
    if (controller.edit !== undefined) {
      opened.current = true;
      hadDraft.current = true;
      return;
    }
    // The draft closed: after a save, or a discard with nothing to bring back, the settings
    // open again on the version now current; a discard of real changes waits with its Undo.
    // Once per closing, so an opening the server refuses is not tried again and again.
    if (hadDraft.current) {
      hadDraft.current = false;
      if (controller.notice?.kind !== "discarded") opened.current = false;
    }
    if (opened.current || controller.busy) return;
    opened.current = true;
    controller.openEditor();
  }, [settingsShown, controller]);
}
