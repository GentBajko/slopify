import type { FocusEvent, FormEvent } from "react";
import { useLayoutEffect, useRef, useState } from "react";

export interface SeenFields {
  // Touched: gone into and left, or pointed at by a hint.
  readonly touched: ReadonlySet<string>;
  readonly typedIn: ReadonlySet<string>;
  readonly pressed: boolean;
  readonly touch: (...fields: readonly string[]) => void;
  readonly press: () => void;
  // For the element around every field.
  readonly handlers: {
    readonly onBlurCapture: (event: FocusEvent<HTMLElement>) => void;
    readonly onChange: (event: FormEvent<HTMLElement>) => void;
  };
}

// What the person has been at in this draft, which decides when a field says what is wrong
// with it. Another draft starts over.
export function useSeenFields(draftId: string | null, onNewDraft: () => void): SeenFields {
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  // The typed fields (the topic, the keywords) the person typed in.
  const [typedIn, setTypedIn] = useState<ReadonlySet<string>>(new Set());
  // Whether the Make button was pressed for this draft: only then does what the server refused
  // about the topic turn the topic field red.
  const [pressed, setPressed] = useState(false);
  const touchedDraft = useRef(draftId);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only another draft starts over, not a new callback.
  useLayoutEffect(() => {
    if (touchedDraft.current !== draftId) {
      touchedDraft.current = draftId;
      setTouched(new Set());
      setTypedIn(new Set());
      onNewDraft();
      setPressed(false);
    }
  }, [draftId]);
  return {
    touched,
    typedIn,
    pressed,
    touch: (...fields) => setTouched((current) => new Set([...current, ...fields])),
    press: () => setPressed(true),
    handlers: {
      onBlurCapture: (event) => {
        const field = (event.target as HTMLElement).dataset.playField;
        if (field) setTouched((current) => new Set([...current, field]));
      },
      // After the box's own change, never before it: a page drawn between the key and the
      // box's change puts the box's old value back and the key is lost (React keeps a value
      // it set as the one the change is measured against). Only the typed boxes count.
      onChange: (event) => {
        const field = (event.target as HTMLElement).dataset.playField;
        if (
          field !== undefined &&
          (field === "title" || field.startsWith("values.")) &&
          !typedIn.has(field)
        )
          setTypedIn((current) => new Set([...current, field]));
      },
    },
  };
}
