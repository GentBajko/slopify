import type { RevisionEdit } from "@app/slices/revisions/model.js";

// The settings draft with one thing changed. Every editor of the settings changes them here.
export function withConfig(
  edit: RevisionEdit,
  change: Partial<RevisionEdit["config"]>,
): RevisionEdit {
  return { ...edit, config: { ...edit.config, ...change } };
}

export function withContent(
  edit: RevisionEdit,
  change: Partial<RevisionEdit["content"]>,
): RevisionEdit {
  return { ...edit, content: { ...edit.content, ...change } };
}
