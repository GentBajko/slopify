import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { readUploadPack } from "@/api";
import type { StatusTone } from "@/components/kit/action-bar";

// A project's upload as the page reads it.
export type PackView = Awaited<ReturnType<typeof readUploadPack>>;

export const uploadPackKey = (projectId: string) => ["studio", "pack", projectId] as const;

// Saves one choice about a project's upload. The server answers with the pack as it now is,
// which the drawer shows at once, and what happened is said in its status line.
export function usePackChange<Choice>({
  projectId,
  save,
  saved,
  failed,
  say,
  alsoShown = [],
}: {
  readonly projectId: string;
  readonly save: (choice: Choice) => Promise<PackView>;
  readonly saved: string;
  // Why it wasn't saved, with what to press again.
  readonly failed: (why: string) => string;
  readonly say: (text: string, tone: StatusTone) => void;
  // Other places that show the choice, read again after it changes.
  readonly alsoShown?: readonly (readonly unknown[])[];
}) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: save,
    onSuccess: (pack) => {
      client.setQueryData(uploadPackKey(projectId), pack);
      for (const queryKey of alsoShown) void client.invalidateQueries({ queryKey });
      say(saved, "success");
    },
    onError: (error: Error) => say(failed(error.message), "error"),
  });
}
