import type { ReactElement } from "react";
import type { Entry } from "@/api";
import { Field, Select } from "@/components/kit/field";
import { editOfForm } from "./revision-form-state.js";
import type { EditorProps } from "./revision-workspace.js";

// The intro or outro picker's value for "this project's version" of an entry the Library has
// changed since the project copied it.
const keptValue = "\u0000kept:";

// The intro or the outro: off, an entry from the Library, or the wording this project copied
// when the Library's entry of the same name has changed since (both are offered then).
export function IntroOutro({
  category,
  view,
  edit,
  entries,
  onChange,
}: {
  readonly category: "intro" | "outro";
  readonly view: EditorProps["view"];
  readonly edit: EditorProps["edit"];
  readonly entries: readonly Entry[];
  readonly onChange: (edit: EditorProps["edit"]) => void;
}): ReactElement {
  const { config } = edit;
  const chosen = config[category]?.name;
  const copy = view.revision.content.promptTemplates[category];
  const library = entries.find((entry) => entry.category === category && entry.name === chosen);
  const split =
    chosen !== undefined &&
    library !== undefined &&
    typeof copy === "string" &&
    view.revision.config[category]?.name === chosen &&
    copy !== library.body;
  const current = edit.content.promptTemplates[category];
  const kept = `${keptValue}${chosen ?? ""}`;
  const value = chosen === undefined ? "" : split && current !== library?.body ? kept : chosen;
  return (
    <Field
      label={category === "intro" ? "Intro" : "Outro"}
      tip={category === "intro" ? "play.intro" : "play.outro"}
    >
      <Select
        value={value}
        onChange={(event) => {
          if (event.target.value === kept && typeof copy === "string") {
            // Back to the wording this project already had.
            onChange(
              editOfForm({
                ...edit,
                config: { ...config, [category]: view.revision.config[category] },
                content: {
                  ...edit.content,
                  promptTemplates: { ...edit.content.promptTemplates, [category]: copy },
                },
              }),
            );
            return;
          }
          const selected = entries.find(
            (entry) => entry.category === category && entry.name === event.target.value,
          );
          const next = { ...config };
          if (selected === undefined) delete next[category];
          else next[category] = { name: selected.name, mode: selected.mode };
          onChange(
            editOfForm({
              ...edit,
              config: next,
              content:
                selected === undefined
                  ? edit.content
                  : {
                      ...edit.content,
                      promptTemplates: {
                        ...edit.content.promptTemplates,
                        [category]: selected.body,
                      },
                    },
            }),
          );
        }}
      >
        <option value="">Off</option>
        {chosen !== undefined &&
        !entries.some((entry) => entry.category === category && entry.name === chosen) ? (
          <option value={chosen}>{chosen} (saved entry)</option>
        ) : null}
        {split ? <option value={kept}>{chosen} · this project's version</option> : null}
        {entries
          .filter((entry) => entry.category === category)
          .map((entry) => (
            <option key={entry.id} value={entry.name}>
              {split && entry.name === chosen
                ? `${entry.name} · newer wording from Prompts`
                : entry.name}
            </option>
          ))}
      </Select>
    </Field>
  );
}
