import type { stageKinds } from "@app/kernel/pipeline.js";
import type { ReactElement, ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { EditSection } from "./revision-controller-types.js";
import type { PromptPart } from "./revision-prompts.js";
import type { EditorProps } from "./revision-workspace.js";

// What every section of the settings takes.
export interface SettingsProps extends Pick<EditorProps, "view" | "edit" | "onChange"> {
  // What is wrong with a field, by its name in the settings.
  readonly problem: (field: string) => string | undefined;
  readonly parts: SettingsParts;
}

// Pieces more than one section shows, drawn for the section that asks.
export interface SettingsParts {
  // A stage's source: made by AI, supplied, or off.
  readonly source: (kind: (typeof stageKinds)[number]) => ReactElement;
  readonly providers: (part: "text" | "voice" | "images") => ReactElement;
  readonly prompts: (part: PromptPart) => ReactElement;
}

// One section: it stays mounted while hidden, so an upload or an unapplied caption edit
// survives a switch.
export function SettingsSection({
  id,
  label,
  current,
  children,
}: {
  readonly id: EditSection;
  readonly label: string;
  readonly current: EditSection;
  readonly children: ReactNode;
}): ReactElement {
  const shown = current === id;
  return (
    <section
      aria-label={label}
      hidden={!shown}
      className={cn("min-w-0 space-y-6", shown ? undefined : "hidden")}
    >
      {children}
    </section>
  );
}

// A group of settings inside a section: a sub-head, then its fields two to a row on desktop.
export function SettingsGroup({
  title,
  children,
  columns = true,
}: {
  readonly title: string;
  readonly children: ReactNode;
  readonly columns?: boolean;
}) {
  return (
    <div className="space-y-4">
      <h3 className="m-0 text-title-3">{title}</h3>
      <div className={cn("grid min-w-0 gap-4", columns && "md:grid-cols-2")}>{children}</div>
    </div>
  );
}
