import type { ReactElement } from "react";
import { Button } from "@/components/kit/button";
import { Field, HelpLine, Textarea } from "@/components/kit/field";
import { helpScope } from "@/components/kit/info-tip";
import { withConfig, withContent } from "@/project/change-setting";
import { ArticleTextField } from "./article-text-field.js";
import type { SettingsProps } from "./settings-section.js";

// Who writes the article and from what, and its text.
export function ArticleSettings({
  view,
  edit,
  onChange,
  problem,
  parts,
}: SettingsProps): ReactElement {
  const { config } = edit;
  return (
    <>
      {parts.source("research")}
      {parts.source("article")}
      {config.sources.research === "provide" ? (
        <Field
          label="Research notes"
          help="Given to the writer with the article prompt, in place of web research."
          error={problem("provided.research")}
        >
          <Textarea
            rows={6}
            value={config.provided.research ?? ""}
            onChange={(event) =>
              onChange(
                withConfig(edit, {
                  provided: { ...config.provided, research: event.target.value },
                }),
              )
            }
          />
        </Field>
      ) : null}
      {parts.providers("text")}
      {parts.prompts("article")}
      {config.sources.article === "off" ? null : (
        <>
          <ArticleTextField
            error={problem("content.articleMarkdown") ?? problem("provided.article")}
            help={
              edit.content.articleEdited
                ? "Your edited article is kept when other settings change. Writing the article again replaces it."
                : undefined
            }
            value={
              (edit.content.articleEdited ? edit.content.articleMarkdown : view.articleMarkdown) ??
              edit.content.articleMarkdown ??
              config.provided.article ??
              ""
            }
            onChange={(text) =>
              onChange(withContent(edit, { articleMarkdown: text, articleEdited: true }))
            }
          />
          {config.sources.article === "generate" ? (
            <div className="flex flex-col items-start gap-1" {...helpScope}>
              <Button
                onClick={() =>
                  onChange({
                    ...edit,
                    regenerate: [...new Set([...(edit.regenerate ?? []), "article:body"])],
                  })
                }
              >
                Write the article again after review
              </Button>
              <HelpLine>
                Paid writing calls when you make it again, with their cost shown first. It replaces
                your edits to the article.
              </HelpLine>
            </div>
          ) : null}
        </>
      )}
    </>
  );
}
