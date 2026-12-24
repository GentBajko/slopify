import type { FillQueueItem } from "@app/slices/studio/model.js";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { readStudioQueue, removeFromStudioQueue } from "@/api";
import { useApp } from "@/app-context";
import type { StatusTone } from "@/components/kit/action-bar";
import { Button } from "@/components/kit/button";
import { HelpLine } from "@/components/kit/field";
import { List, ListRow } from "@/components/kit/list-row";
export const studioQueueKey = ["studio", "queue"] as const;

// What the extension fills in next, in order, each removable. Nothing while nothing waits.
export function WaitingForStudio({
  say,
}: {
  readonly say: (text: string, tone: StatusTone) => void;
}): ReactNode {
  const { api } = useApp();
  const client = useQueryClient();
  const queue = useQuery({ queryKey: studioQueueKey, queryFn: () => readStudioQueue(api) });
  const remove = useMutation({
    mutationFn: (entry: FillQueueItem) => removeFromStudioQueue(api, entry.projectId, entry.short),
    onSuccess: (waiting) => client.setQueryData(studioQueueKey, waiting),
    onError: (error) =>
      say(
        `Couldn't remove it from Waiting for Studio: ${error.message} Press Remove again.`,
        "error",
      ),
  });
  const entries = queue.data ?? [];
  if (entries.length === 0) return null;
  return (
    <section aria-label="Waiting for Studio">
      <div className="sl-kicker">Waiting for Studio</div>
      <HelpLine className="mb-2">
        Each upload dialog you open in Studio is filled with the first one, which then leaves the
        list.
      </HelpLine>
      <List label="Waiting to be filled">
        {entries.map((entry, index) => {
          const what = entry.short === null ? "Video" : `Short ${String(entry.short)}`;
          return (
            <ListRow
              key={`${entry.projectId}-${String(entry.short)}`}
              title={`${entry.projectTitle} · ${what}`}
              meta={
                index === 0
                  ? "Next: filled in the next upload dialog you open in Studio."
                  : `Filled after ${String(index)} more upload${index === 1 ? "" : "s"}.`
              }
              actions={
                <Button
                  variant="quiet"
                  size="small"
                  disabled={remove.isPending}
                  aria-label={`Remove ${entry.projectTitle} ${what.toLowerCase()} from Waiting for Studio`}
                  onClick={() => remove.mutate(entry)}
                >
                  Remove
                </Button>
              }
            />
          );
        })}
      </List>
    </section>
  );
}
