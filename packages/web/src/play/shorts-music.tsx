import type { ReactElement } from "react";
import { FilePick } from "@/play/provided";
import { type PlayFormState, shortsOn } from "@/play/state";

// The shorts' own background music, the same pick in Create and in a template's Fine-tune.
export function ShortsMusicPick({
  form,
  problem,
  onPick,
  onReattach,
  onRemove,
}: {
  readonly form: PlayFormState;
  readonly problem: (field: string) => string | undefined;
  readonly onPick: (files: readonly File[]) => void;
  readonly onReattach: ((key: string, file: File) => void) | undefined;
  readonly onRemove: (key: string) => void;
}): ReactElement {
  const music = form.provided.shortsMusic;
  return (
    <div className="basis-full">
      <FilePick
        field="shorts.music"
        label="Background music (optional): an audio file, looped if shorter than a short"
        accept="audio/*"
        disabled={!shortsOn(form)}
        uploads={music === undefined ? [] : [music]}
        problem={problem("shorts.music")}
        onPick={onPick}
        onReattach={onReattach}
        onRemove={onRemove}
      />
    </div>
  );
}
