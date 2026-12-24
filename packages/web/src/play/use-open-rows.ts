import type { RefObject } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { usePlaySession } from "@/play/draft-context";
import { focusPlayField } from "@/play/field-targets";
import { isTopicField } from "@/play/problems";
import { rowOf, rowsOfSection, type SetupRowId } from "@/play/setup-rows";

// Which rows of the setup are open. One at a time by hand; the first that needs something as a
// draft arrives; and whichever holds a field that a hint, a link or the guided tour points at.
export function useOpenRows({
  root,
  heading,
  reviewHeading,
  session,
  settled,
  touring,
  rowsShown,
  flagged,
  topics,
  llmRow,
  variants,
  variantOpen,
  openVariant,
}: {
  readonly root: RefObject<HTMLElement | null>;
  readonly heading: RefObject<HTMLElement | null>;
  readonly reviewHeading: RefObject<HTMLElement | null>;
  readonly session: ReturnType<typeof usePlaySession>;
  // The lists the rules read, the first-run defaults and a starter template have arrived.
  readonly settled: boolean;
  readonly touring: boolean;
  // The rows on screen while these are open: a row can be there only because it is open.
  readonly rowsShown: (open: ReadonlySet<SetupRowId>) => readonly { readonly id: SetupRowId }[];
  readonly flagged: (row: SetupRowId) => boolean;
  readonly topics: readonly string[];
  readonly llmRow: SetupRowId;
  // The other videos of the draft, whose keywords open in a panel of their own.
  readonly variants: readonly { readonly id: string }[];
  readonly variantOpen: string | null;
  readonly openVariant: (id: string) => void;
}): {
  readonly rows: readonly { readonly id: SetupRowId }[];
  readonly open: ReadonlySet<SetupRowId>;
  readonly setRow: (row: SetupRowId, open: boolean) => void;
  // Folds the open rows that don't pass.
  readonly keepOpen: (keep: (row: SetupRowId) => boolean) => void;
} {
  const [open, setOpen] = useState<ReadonlySet<SetupRowId>>(new Set());
  const rows = rowsShown(open);
  // Brings a row's line into view when it is off screen, and leaves the page alone when not.
  const showRow = (row: SetupRowId): void => {
    requestAnimationFrame(() => {
      root.current
        ?.querySelector(`[data-setup-row="${row}"] [data-row-head]`)
        ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
  };
  const firstProblemRow = useRef<() => SetupRowId | undefined>(() => undefined);
  firstProblemRow.current = () => rows.find((row) => flagged(row.id))?.id;
  // A fresh draft saved for the first time gets its id without being another draft, so only a
  // new operation (open, new draft, discard) or a different id decides again.
  const openedFor = useRef<{ readonly generation: number; readonly id: string | null } | null>(
    null,
  );
  const generation = session.generation();
  // Which draft the person (or a reveal) already opened a row in: the arrival choice leaves
  // that alone, however late the lists it waits for arrive.
  const rowsChosen = useRef<{ readonly generation: number; readonly id: string | null } | null>(
    null,
  );
  const chooseRows = (): void => {
    rowsChosen.current = { generation: session.generation(), id: session.activeId };
  };
  // The first row that needs something opens when a draft is opened; the rest stay folded
  // until Change. Decided once per draft, after the lists the rules read and the first-run
  // defaults have arrived (and not for a fresh draft the starter template is about to
  // replace), so a row never folds away while it is being fixed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: decided once per opened draft.
  useEffect(() => {
    if (!settled) return;
    const before = openedFor.current;
    openedFor.current = { generation, id: session.activeId };
    if (
      before !== null &&
      before.generation === generation &&
      (before.id === session.activeId || before.id === null)
    )
      return;
    // The guided tour opens the rows it points into itself.
    if (touring) return;
    // A frame later, so what this draft's opening filled in by itself (the first-run defaults)
    // is already counted.
    requestAnimationFrame(() => {
      const chosen = rowsChosen.current;
      if (
        chosen !== null &&
        chosen.generation === generation &&
        (chosen.id === session.activeId || chosen.id === null)
      )
        return;
      const first = firstProblemRow.current();
      setOpen(new Set(first === undefined ? [] : [first]));
      if (first !== undefined) showRow(first);
    });
  }, [settled, session.activeId, generation]);
  // A reveal (the hint under the button, the summary's links, Prompts → Make a video) opens
  // the one row that holds the field, closing the others, then focuses it. A section without a
  // field (the guided tour) opens that section's rows.
  const focusSequence = useRef<number | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs for each reveal, and again once what holds the field is open.
  useLayoutEffect(() => {
    const reveal = session.reveal;
    if (!reveal) focusSequence.current = null;
    if (!reveal || reveal.sequence === focusSequence.current || !root.current) return;
    const field = reveal.field;
    const variant = field ? /^items\.([^.]+)(\.|$)/.exec(field)?.[1] : undefined;
    if (reveal.section === "review") {
      focusSequence.current = reveal.sequence;
      if (field && focusPlayField(root.current, field)) return;
      reviewHeading.current?.focus();
      return;
    }
    if (variant !== undefined && variants.some((one) => one.id === variant)) {
      if (variantOpen !== variant) {
        openVariant(variant);
        return;
      }
    } else if (!(field && isTopicField(field, topics))) {
      const owner = field ? rowOf(field, llmRow) : undefined;
      const wanted = owner === undefined ? rowsOfSection(reveal.section) : [owner];
      if (wanted.some((row) => !open.has(row))) {
        chooseRows();
        setOpen(owner === undefined ? new Set([...open, ...wanted]) : new Set<SetupRowId>([owner]));
        return;
      }
    }
    focusSequence.current = reveal.sequence;
    if (field && focusPlayField(root.current, field)) return;
    heading.current?.focus();
  }, [session.reveal, open, variantOpen]);

  // One row open at a time: opening a row folds the others, and it comes into view.
  const setRow = (row: SetupRowId, next: boolean): void => {
    chooseRows();
    setOpen((current) => {
      if (next) return new Set<SetupRowId>([row]);
      const changed = new Set(current);
      changed.delete(row);
      return changed;
    });
    if (next) showRow(row);
  };
  return {
    rows,
    open,
    setRow,
    keepOpen: (keep) => setOpen((current) => new Set([...current].filter(keep))),
  };
}
