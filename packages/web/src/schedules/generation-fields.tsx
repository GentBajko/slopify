import { briefMax, type TopicGeneration, type TopicScoring } from "@app/slices/schedules/schema.js";
import { useQuery } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { useApp } from "@/app-context";
import { Field, HelpLine, Input, Select, Textarea } from "@/components/kit/field";
import { helpScope } from "@/components/kit/info-tip";
import { limitCount } from "@/lib/limit-count";
import { ModelPicker, ProviderPicker } from "@/play/pickers";
import { providersQuery } from "@/queries";
import type { ScheduleProblems } from "./form-checks";

// A count as a sentence, "12 of 4,000 characters.": an over-limit count ends in its own stop.
const sentence = (text: string): string => (text.endsWith(".") ? text : `${text}.`);

// The series brief and whether the schedule asks an LLM for its next topics.
export function GenerationFields({
  problems,
  brief,
  onBrief,
  generation,
  onGeneration,
  scoring,
  onScoring,
  templateLlm,
}: {
  readonly problems: ScheduleProblems;
  readonly brief: string;
  readonly onBrief: (text: string) => void;
  readonly generation: TopicGeneration;
  readonly onGeneration: (next: TopicGeneration) => void;
  readonly scoring: TopicScoring;
  readonly onScoring: (next: TopicScoring) => void;
  readonly templateLlm: { readonly provider: string; readonly model: string } | undefined;
}): ReactElement {
  const { api } = useApp();
  const providers = useQuery({ ...providersQuery(api), enabled: generation.mode !== "off" });
  const own = generation.llm;
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-3 border-0 border-t border-line p-0 pt-5 min-[700px]:col-span-2">
      <legend className="float-left mb-1 w-full text-title-3 font-semibold">
        Topic generation
      </legend>
      <p className="m-0 text-small text-ink-2">
        When the queue runs low, one AI call suggests more topics from the series brief, skipping
        titles already made or listed under the channel's Titles to avoid.
      </p>
      <Field
        label="Series brief (optional)"
        id="schedule-brief"
        help={`Empty uses the channel's series brief. ${sentence(limitCount(brief.length, briefMax, "characters"))}`}
        error={problems.brief}
      >
        <Textarea
          rows={3}
          maxLength={briefMax}
          value={brief}
          onChange={(event) => onBrief(event.target.value)}
          placeholder="Ancient history, documentary style. Famous rulers and places first."
        />
      </Field>
      <div className="grid gap-4 min-[700px]:grid-cols-2">
        <Field
          label="New topics"
          id="schedule-generation"
          help={
            generation.mode === "hold"
              ? "They wait under Topics waiting until you approve them. Each batch is one AI call."
              : generation.mode === "queue"
                ? "They join the end of the queue. Each batch is one AI call."
                : "Or have the AI suggest topics, one AI call per batch."
          }
          error={problems.generation}
        >
          <Select
            value={generation.mode}
            onChange={(event) => {
              const mode = event.target.value;
              onGeneration({
                ...generation,
                mode: mode === "queue" || mode === "hold" ? mode : "off",
              });
            }}
          >
            <option value="off">Off: add topics yourself</option>
            <option value="queue">Generate and queue directly</option>
            <option value="hold">Generate and hold for approval</option>
          </Select>
        </Field>
        {generation.mode === "off" ? null : (
          <Field
            label="Keep at least this many queued"
            id="schedule-keep"
            help="Slopify asks for more once fewer are queued. 1 to 100."
          >
            <Input
              type="number"
              min={1}
              max={100}
              value={String(generation.keepAtLeast)}
              onChange={(event) => {
                const value = Math.round(Number(event.target.value));
                onGeneration({
                  ...generation,
                  keepAtLeast: Number.isFinite(value) ? Math.min(100, Math.max(1, value)) : 1,
                });
              }}
            />
          </Field>
        )}
      </div>
      <Field
        label="Rank topics"
        id="schedule-scoring"
        help={
          scoring === "search"
            ? "Sends each new topic's title to Google, DuckDuckGo and Wikipedia. Nothing else leaves this computer."
            : scoring === "library" && generation.mode === "off"
              ? "Scores your topics when you press Rescore; your own and moved topics keep their place."
              : scoring === "library"
                ? "Scores each new topic 0 to 100, best first; nothing leaves this computer."
                : "Ranking scores each topic 0 to 100 and puts the best first."
        }
      >
        <Select
          value={scoring}
          onChange={(event) => {
            const next = event.target.value;
            onScoring(next === "library" || next === "search" ? next : "off");
          }}
        >
          <option value="off">Off: no scores, in the order topics arrive</option>
          <option value="library">By what the library already covers</option>
          <option value="search">
            Also by public search interest (sends topic titles to Google, DuckDuckGo and Wikipedia)
          </option>
        </Select>
      </Field>
      {generation.mode === "off" ? null : (
        <div className="flex flex-col gap-3" {...helpScope}>
          <div className="flex items-center gap-1">
            <label className="inline-flex items-center gap-2 text-small">
              <input
                type="checkbox"
                checked={own === null}
                onChange={(event) =>
                  onGeneration({
                    ...generation,
                    llm: event.target.checked
                      ? null
                      : {
                          provider: templateLlm?.provider ?? "",
                          model: templateLlm?.model ?? "",
                        },
                  })
                }
              />
              Use the template's AI model
              {own === null && templateLlm !== undefined && templateLlm.provider !== ""
                ? ` (${templateLlm.provider} · ${templateLlm.model})`
                : ""}
            </label>
          </div>
          <HelpLine>
            {own === null
              ? "Untick to pick another, such as a cheaper model."
              : "Topics are suggested by the service and model below."}
          </HelpLine>
          {own === null ? null : (
            <div className="grid gap-4 min-[700px]:grid-cols-2">
              <ProviderPicker
                label="Service"
                family="llm"
                providers={providers.data?.providers ?? []}
                value={own.provider}
                problem={providers.error?.message}
                onPick={(provider) => onGeneration({ ...generation, llm: { provider, model: "" } })}
              />
              <ModelPicker
                label="Model"
                provider={own.provider}
                value={own.model}
                problem={undefined}
                onPick={(model) => onGeneration({ ...generation, llm: { ...own, model } })}
              />
            </div>
          )}
        </div>
      )}
    </fieldset>
  );
}
