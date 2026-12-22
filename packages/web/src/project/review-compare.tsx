import type { Output } from "@app/slices/storage/model.js";
import { useQuery } from "@tanstack/react-query";
import { type ReactElement, useState } from "react";
import { useApp } from "@/app-context";
import { Button } from "@/components/kit/button";
import { Dialog } from "@/components/kit/dialog";
import { type Aspect, MediaFrame } from "@/components/kit/media";
import { startedAt } from "@/lib/utils";
import { earlierPictureOf, revisionFileUrl } from "./revision-api.js";
import { useCurrentRevisionView, useOutputMedia } from "./revision-media.js";

// A picture beside the one it replaced, to judge a remake or a replacement: before on the
// left, now on the right, each with the prompt that made it. `open` is what a tile's "Compare
// with previous" calls, defined only once an earlier picture is found: a project with one
// saved version has none, so it is never offered there. The search runs when `look` is called
// (the tile's More opening), or at once with `eager`, for a More that would hold nothing else.
export function useCompare(
  output: Output | undefined,
  name: string,
  aspect: Aspect,
  eager = false,
): {
  readonly open: (() => void) | undefined;
  readonly dialog: ReactElement | null;
  readonly look: () => void;
} {
  const [open, setOpen] = useState(false);
  const [asked, setAsked] = useState(false);
  const { api } = useApp();
  const view = useCurrentRevisionView();
  const media = useOutputMedia(output);
  const current =
    output === undefined
      ? undefined
      : view?.outputs.find((row) => row.output.id === output.id && row.selected);
  const possible = view !== undefined && view.revision.parentId !== null && current !== undefined;
  const earlier = useQuery({
    queryKey: ["earlier-picture", view?.revision.id, current?.recordId],
    enabled: possible && (asked || eager),
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async () => {
      if (view === undefined || current === undefined) return null;
      const { id, projectId } = view.revision;
      const reply = await earlierPictureOf(api, projectId, id, current.recordId);
      if (!reply.ok) throw new Error(reply.message);
      const { earlier } = reply.value;
      return earlier === null
        ? null
        : {
            url: revisionFileUrl(api, projectId, earlier.revisionId, earlier.recordId),
            prompt: earlier.prompt ?? undefined,
            savedAt: earlier.savedAt,
          };
    },
  });
  const look = () => setAsked(true);
  const found = earlier.data ?? undefined;
  if (output === undefined || media === undefined || found === undefined)
    return { open: undefined, dialog: null, look };
  const title = name.charAt(0).toUpperCase() + name.slice(1);
  return {
    look,
    open: () => setOpen(true),
    dialog: (
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={`${title}: before and now`}
        className="max-w-[min(1100px,calc(100vw-32px))]"
        footer={<Button onClick={() => setOpen(false)}>Close</Button>}
      >
        <div className="grid gap-4 md:grid-cols-2">
          <Side
            label={`Before · saved ${startedAt(found.savedAt)}`}
            src={found.url}
            alt={`${title}, previous version`}
            prompt={found.prompt}
            aspect={aspect}
          />
          <Side
            label="Now"
            src={media.url}
            alt={`${title}, current version`}
            prompt={output.meta.prompt}
            aspect={aspect}
          />
        </div>
      </Dialog>
    ),
  };
}

function Side({
  label,
  src,
  alt,
  prompt,
  aspect,
}: {
  readonly label: string;
  readonly src: string;
  readonly alt: string;
  readonly prompt: string | undefined;
  readonly aspect: Aspect;
}): ReactElement {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <MediaFrame src={src} alt={alt} aspect={aspect} title={label} />
      <p className="m-0 max-h-[160px] overflow-y-auto break-words text-small text-ink-2">
        {prompt === undefined || prompt.trim() === ""
          ? "No prompt is stored with this picture: it was uploaded, or made before prompts were kept."
          : `Prompt: ${prompt}`}
      </p>
    </div>
  );
}
