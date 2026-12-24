import type { PlayDraftDocument } from "@app/slices/play-drafts/model.js";
import type { ProviderStatus } from "@app/slices/settings/model.js";
import { channelOfTemplate } from "@/channels/members-tabs";
import { templateProviderDefaults } from "@/play/draft-state";
import { readiness } from "@/play/problems";
import { rowOrigin, type useTemplateOrigin } from "@/play/row-origin";
import type { SetupRowId } from "@/play/setup-rows";
import type { TemplateSummary } from "@/templates/api";

// Where each row's setup came from, as the row says it: "From <template>" or "Changed here".
// Nothing for a draft made without a template.
export function rowOrigins(
  document: PlayDraftDocument,
  origin: ReturnType<typeof useTemplateOrigin>,
  template: TemplateSummary | undefined,
  providers: readonly ProviderStatus[],
): (row: SetupRowId) => string | undefined {
  // A template's own channel is where it is listed, not a field of its setup: a draft made from
  // it starts in that channel, which is the template's, not a change made here.
  const templateSetup =
    origin === undefined
      ? undefined
      : {
          ...origin,
          channelId:
            origin.channelId ?? (template === undefined ? undefined : channelOfTemplate(template)),
        };
  // A service the template picked that can't be used here, which Create may have replaced.
  const unusable = (service: string): boolean => {
    const found = providers.find((one) => one.id === service);
    return found !== undefined && !readiness(found).ok;
  };
  return (row) =>
    templateSetup === undefined
      ? undefined
      : rowOrigin(row, document, templateSetup, unusable, templateProviderDefaults()) === "template"
        ? `From ${template?.name ?? "the template"}`
        : "Changed here";
}
