import { useRef, useState } from "react";
import { useApp } from "@/app-context";
import { makeNextChapter } from "@/templates/api";

// "Make the next chapter": the server makes the draft, then Create opens on it. A retry of a
// press whose answer was lost reuses the same draft id, so it never makes a second draft.
export function useNextChapter(
  projectId: string,
  openDraft: ((draftId: string) => Promise<boolean>) | undefined,
):
  | { readonly run: () => void; readonly pending: boolean; readonly error: string | undefined }
  | undefined {
  const { api } = useApp();
  const draftId = useRef<string | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  if (openDraft === undefined) return undefined;
  return {
    pending,
    error,
    run: () => {
      if (pending) return;
      draftId.current ??= crypto.randomUUID();
      setPending(true);
      setError(undefined);
      void makeNextChapter(api, projectId, draftId.current)
        .then(async (reply) => {
          if (!reply.ok) {
            setError(reply.message);
            return;
          }
          if (await openDraft(reply.value.draft.id)) draftId.current = undefined;
          else
            setError(
              "The next chapter's draft was made, but Create could not open it because the draft open there is not saved yet. Open Create, let it save, then press Make the next chapter again.",
            );
        })
        .catch((thrown: unknown) =>
          setError(
            `The next chapter could not be made (${thrown instanceof Error ? thrown.message : "the connection dropped"}). Press Make the next chapter again.`,
          ),
        )
        .finally(() => setPending(false));
    },
  };
}
