import type { EntryDraft, PromptDraft } from "@app/slices/library/model.js";
import { useRef, useState } from "react";
import {
  bodyProblems,
  draftProblems,
  draftWarnings,
  type FieldError,
  firstProblem,
  nameProblems,
  problemsToSay,
  slotNames,
} from "@/lib/draft-lint";

// What the prompt, intro and outro editors (and Create's New prompt) hold a text to while it is
// typed, and when each problem is said. The rules are the shared lint of `@/lib/draft-lint`.
export function useTextCheck<Draft extends PromptDraft | EntryDraft>(
  draft: Draft,
  setDraft: (next: Draft) => void,
  // The stored text's own keyword names, which its save lets through, as the server does.
  grandfathered: readonly string[] = [],
) {
  const [refused, setRefused] = useState<readonly FieldError[]>([]);
  // A missing name or text is said only once it matters: after the name was left empty, or
  // after a press of Save.
  const [nameLeft, setNameLeft] = useState(false);
  const [tried, setTried] = useState(false);
  const nameBox = useRef<HTMLInputElement>(null);

  const problems = draftProblems(draft, refused, grandfathered);
  const nameEmpty = draft.name.trim() === "";
  const bodyEmpty = draft.body.trim() === "";
  const said = problemsToSay(problems, draft, { tried, nameLeft });
  const named = nameProblems(said);
  return {
    problems,
    nameEmpty,
    bodyEmpty,
    // The sentence beside Save.
    blocked: firstProblem(said),
    slots: slotNames(draft.body),
    // An untouched text is not an error in the box: its "Enter the text." is the sentence beside
    // Save, not a red mark on a field nobody has typed in yet.
    lint: bodyEmpty ? [] : bodyProblems(problems),
    warnings: bodyEmpty ? [] : draftWarnings(draft),
    // Spread on the Name field: its error, when there is one to say.
    nameField: named.length === 0 ? {} : { error: named.map((one) => one.message).join(" ") },
    // Spread on the Name field's input.
    nameInput: {
      ref: nameBox,
      onBlur: () => {
        if (nameEmpty) setNameLeft(true);
      },
    },
    // A refusal names its fields and stands until those fields are edited, which is how a
    // collision keeps Save held while the taken name is still on the form.
    refuse: setRefused,
    edit: (next: Draft, ...fields: readonly string[]): void => {
      setDraft(next);
      setRefused((current) => current.filter((problem) => !fields.includes(problem.field)));
    },
    // Whether Save may go ahead. When not, the first problem is said beside Save, and a missing
    // name is marked on its field, which gets the cursor.
    ready: (): boolean => {
      if (problems.length === 0) return true;
      setTried(true);
      if (nameProblems(problems).length > 0) nameBox.current?.focus();
      return false;
    },
    // Back to a form nobody has touched.
    reset: (): void => {
      setTried(false);
      setNameLeft(false);
    },
  };
}
