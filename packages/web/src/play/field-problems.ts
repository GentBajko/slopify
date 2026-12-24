import type { FieldError } from "@app/slices/admission/rules.js";
import { fixOf } from "@/play/admission";
import type { PlayFormState } from "@/play/state";
import type { SeenFields } from "@/play/use-seen-fields";

// A field says what is wrong with it once it has been touched, or once the server refused
// it. What is typed (the topic, the keywords) turns red only once the person typed in it and
// left it, or pressed the Make button: going in and out of an empty box is not a mistake.
// The topic and the services say it in the words of their row and the hint ("Type what the
// video is about"), not the rule's.
export function fieldProblems({
  form,
  errors,
  refused,
  own,
  seen,
  canonical: canonicalOf,
}: {
  readonly form: PlayFormState;
  readonly errors: readonly FieldError[];
  // The errors the server marked, among `errors`, and the ones the form's own rules found.
  readonly refused: readonly FieldError[];
  readonly own: readonly FieldError[];
  readonly seen: Pick<SeenFields, "touched" | "typedIn" | "pressed">;
  // The field on screen that a field's name stands for.
  readonly canonical: (field: string) => string;
}): (field: string) => string | undefined {
  return (field) => {
    const canonical = canonicalOf(field);
    const found = errors.find((error) => {
      if (canonicalOf(error.field) !== canonical) return false;
      const left = seen.touched.has(field) || seen.touched.has(canonical);
      if (error.field === "title" || error.field.startsWith("values."))
        return (
          (left && (seen.typedIn.has(field) || seen.typedIn.has(canonical))) ||
          (refused.includes(error) && seen.pressed)
        );
      return left || refused.includes(error);
    });
    if (found === undefined) return undefined;
    const server = refused.includes(found) && !own.some((other) => other.field === found.field);
    const formWords =
      found.field === "title" ||
      found.field.startsWith("values.") ||
      ["llm", "audio", "images"].includes(found.field);
    return server || !formWords ? found.message : (fixOf(form, found) ?? found.message);
  };
}
