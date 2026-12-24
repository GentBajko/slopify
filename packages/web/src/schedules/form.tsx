import { type Cadence, validTimeZone } from "@app/slices/schedules/calendar.js";
import type { ScheduleCreate, ScheduleSummary } from "@app/slices/schedules/model.js";
import {
  type ScheduleRelease,
  type TopicGeneration,
  type TopicScoring,
  topicGenerationOff,
} from "@app/slices/schedules/schema.js";
import { templateKeywords } from "@app/slices/schedules/topic-list.js";
import { useQuery } from "@tanstack/react-query";
import { type ReactElement, useId, useState } from "react";
import { useApp } from "@/app-context";
import { Button } from "@/components/kit/button";
import { Callout } from "@/components/kit/callout";
import { Field, Input, Select } from "@/components/kit/field";
import { browserZone } from "@/lib/zoned";
import { keywordOrigins } from "@/play/admission";
import { readProjectTemplate } from "@/templates/api";
import { CadenceFields } from "./cadence-fields.js";
import {
  centsToDollars,
  dollarsToCents,
  type ScheduleProblems,
  scheduleProblems,
  timeZoneNames,
} from "./form-checks";
import { GenerationFields } from "./generation-fields.js";
import { ReleaseFields, releaseLines } from "./release-fields";
import { localScheduleTime, scheduleInstant } from "./time";
import { initialQueue, type QueueContext, queueResult, TopicFields } from "./topic-queue";
import { useScheduleSave } from "./use-schedule-save.js";

export function ScheduleForm({
  templates,
  pending,
  onCreated,
  onError,
  editing,
  templateId: picked,
  onCancel,
  error,
  onBusy,
}: {
  readonly templates: readonly {
    readonly id: string;
    readonly name: string;
    readonly version: number;
  }[];
  readonly pending: boolean;
  readonly onCreated: () => void;
  readonly onError: (message: string) => void;
  readonly editing: ScheduleSummary | null;
  // A new schedule's template, picked already (Edit template → New schedule, or New schedule
  // on a template's row of its channel).
  readonly templateId?: string | undefined;
  readonly onCancel: () => void;
  // The last refusal, shown at the top of the form it belongs to.
  readonly error?: string | null;
  readonly onBusy: (busy: boolean) => void;
}): ReactElement {
  const { api } = useApp();
  const [name, setName] = useState(editing?.name ?? "");
  // A template asked for elsewhere starts picked, when it is one a schedule can run.
  const [templateId, setTemplateId] = useState(
    editing?.templateId ?? (templates.some((one) => one.id === picked) ? (picked ?? "") : ""),
  );
  // Design schedules (Ahead of each date) are made in their design template's editor.
  const [kind, setKind] = useState<Exclude<Cadence["kind"], "by-date">>(
    editing === null || editing.cadence.kind === "by-date" ? "daily" : editing.cadence.kind,
  );
  const [onceAt, setOnceAt] = useState(
    editing?.cadence.kind === "once" ? localScheduleTime(editing.cadence.at, editing.timezone) : "",
  );
  const [time, setTime] = useState(
    editing && editing.cadence.kind !== "once" ? editing.cadence.time : "09:00",
  );
  const [days, setDays] = useState<readonly number[]>(
    editing?.cadence.kind === "weekly" ? editing.cadence.days : [1, 3, 5],
  );
  const [timezone, setTimezone] = useState(() => editing?.timezone ?? browserZone());
  const [missedPolicy, setMissedPolicy] = useState<"skip" | "run-once">(
    editing?.missedPolicy ?? "skip",
  );
  // Typed in US dollars; the server stores cents.
  const [spendLimit, setSpendLimit] = useState(centsToDollars(editing?.spendLimitCents));
  const [queue, setQueue] = useState(() => initialQueue(editing?.items ?? []));
  const [topicKeyword, setTopicKeyword] = useState<string | null>(editing?.topicKeyword ?? null);
  const [fixed, setFixed] = useState<Readonly<Record<string, string>>>(editing?.values ?? {});
  const [brief, setBrief] = useState(editing?.brief ?? "");
  const [generation, setGeneration] = useState<TopicGeneration>(
    editing?.topicGeneration ?? topicGenerationOff,
  );
  const [scoring, setScoring] = useState<TopicScoring>(editing?.topicScoring ?? "off");
  const [releases, setReleases] = useState<readonly ScheduleRelease[] | null>(
    // A server from before release times sends none.
    (editing?.releases ?? []).length === 0 ? null : (editing?.releases ?? null),
  );
  const zonesId = useId();

  // A schedule always runs its template as it is now, so each template shows its newest
  // version; only a template deleted since keeps the version the schedule last saved.
  const options =
    editing && !templates.some((row) => row.id === editing.templateId)
      ? [
          ...templates,
          { id: editing.templateId, version: editing.templateVersion, name: "Saved template" },
        ]
      : templates;
  const selectedTemplate = options.find((template) => template.id === templateId);
  const template = useQuery({
    queryKey: ["project-template", templateId],
    enabled: templateId !== "",
    queryFn: async () => {
      const reply = await readProjectTemplate(api, templateId);
      if (!reply.ok) throw new Error(reply.message);
      return reply.value;
    },
  });
  const form = template.data?.document.form;
  const origins =
    form === undefined
      ? undefined
      : keywordOrigins({
          form,
          prompts: template.data?.document.librarySnapshot?.prompts ?? [],
          entries: template.data?.document.librarySnapshot?.entries ?? [],
        });
  // The stored values, plus any keyword the project title names: a template saved without a
  // value for its title's keyword still offers it here.
  const keywords = form === undefined ? [] : templateKeywords(form);
  // Until the person picks one: the keyword the project title uses, else the first.
  const chosenKeyword =
    topicKeyword !== null && keywords.includes(topicKeyword)
      ? topicKeyword
      : (keywords.find((name) => form?.title.includes(`{{${name}}}`)) ?? keywords[0] ?? null);
  const everyRun: Record<string, string> = Object.fromEntries(
    keywords
      .filter((name) => name !== chosenKeyword)
      .map((name) => [name, fixed[name] ?? form?.values[name] ?? ""]),
  );
  const context: QueueContext = {
    keywords,
    topicKeyword: chosenKeyword,
    everyRun,
    form,
    kept: editing?.items ?? [],
    ...(origins === undefined ? {} : { origins }),
  };
  const topics = queueResult(queue, context);
  // The days a run starts on (every day for a daily schedule), and how many shorts each makes.
  const runDays = kind === "weekly" ? days : kind === "daily" ? [0, 1, 2, 3, 4, 5, 6] : [];
  const shortCount =
    form !== undefined && form.sources.audio !== "off" && form.shorts?.enabled === true
      ? Math.max(0, Math.min(10, Number(form.shorts.count) || 0))
      : 0;

  const check = (): ScheduleProblems =>
    scheduleProblems({
      name,
      templateChosen: selectedTemplate !== undefined,
      kind,
      onceAt,
      time,
      days,
      timezone,
      spend: spendLimit,
      topicProblems: topics.problems,
      topicCount: topics.rows.length,
      brief,
      generationLlm: generation.llm,
    });

  // What the fields come to, as the server takes it. Throws the sentence that stops it.
  const build = (): ScheduleCreate => {
    if (!selectedTemplate) throw new Error("Choose a template before saving the schedule.");
    const selectedZone = timezone.trim();
    if (!validTimeZone(selectedZone))
      throw new Error("Enter a timezone name like Europe/Tirane or America/New_York.");
    const cadence: Cadence =
      kind === "once"
        ? { kind, at: scheduleInstant(onceAt, selectedZone) }
        : kind === "weekly"
          ? { kind, time, days }
          : { kind, time };
    const limit = dollarsToCents(spendLimit);
    if (limit === undefined)
      throw new Error(
        "Enter the spend ceiling in US dollars, such as 5 or 2.50, or leave it empty.",
      );
    return {
      id: editing?.id ?? crypto.randomUUID(),
      name: name.trim(),
      templateKind: "project",
      templateId: selectedTemplate.id,
      templateVersion: selectedTemplate.version,
      cadence,
      timezone: selectedZone,
      missedPolicy,
      overlapPolicy: "skip",
      spendLimitCents: limit,
      // A topic's own values override the every-run ones for its run.
      items: topics.rows,
      topicKeyword: chosenKeyword,
      values: everyRun,
      brief: brief.trim() === "" ? null : brief.trim(),
      topicGeneration: generation,
      topicScoring: scoring,
      releases:
        releases === null || kind === "once" ? [] : releaseLines(releases, runDays, shortCount),
    };
  };
  const { saving, uncertain, tried, submit } = useScheduleSave({
    editing,
    pending,
    check,
    build,
    onError,
    onBusy,
    onSaved: () => {
      setName("");
      setQueue(initialQueue([]));
      onCreated();
    },
  });
  const problems: ScheduleProblems = tried ? check() : {};

  return (
    <section aria-label={editing ? "Edit schedule" : "New schedule"}>
      {error ? (
        <Callout tone="danger" title="The schedule wasn't saved." className="mb-4">
          {error}
        </Callout>
      ) : null}
      {/* noValidate: the form's own checks mark each field in words and move focus to the first,
          instead of the browser's bubble on one required field at a time. */}
      <form noValidate onSubmit={(event) => void submit(event)}>
        <fieldset
          disabled={saving || uncertain || pending}
          className="m-0 grid min-w-0 gap-4 border-0 p-0 min-[700px]:grid-cols-2"
        >
          <Field label="Name" id="schedule-name" error={problems.name}>
            <Input
              required
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Monday morning stories"
            />
          </Field>
          <Field
            label="Template"
            id="schedule-template"
            help="Runs use its newest version until you approve one for schedules in Edit template, then the newest approved one."
            error={problems.template}
          >
            <Select
              required
              value={templateId}
              onChange={(event) => setTemplateId(event.target.value)}
              disabled={options.length === 0}
            >
              <option value="">Choose a template</option>
              {options.map((template) => (
                <option key={template.id} value={template.id}>
                  {template.name} · v{template.version}
                </option>
              ))}
            </Select>
          </Field>
          <CadenceFields
            cadence={{ kind, onceAt, time, days }}
            onChange={(next) => {
              if (next.kind !== undefined) setKind(next.kind);
              if (next.onceAt !== undefined) setOnceAt(next.onceAt);
              if (next.time !== undefined) setTime(next.time);
            }}
            onDays={setDays}
            problems={problems}
          />
          <Field
            label="Timezone"
            id="schedule-timezone"
            help={`Start typing to pick from the list. This computer uses ${localZone}.`}
            error={problems.timezone}
          >
            <Input
              value={timezone}
              list={zonesId}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setTimezone(event.target.value)}
              placeholder="Europe/Tirane"
            />
          </Field>
          <datalist id={zonesId}>
            {timeZoneNames().map((zone) => (
              <option key={zone} value={zone} />
            ))}
          </datalist>
          <Field
            label="Missed run"
            id="schedule-missed"
            help="Runs start only while Slopify is open and the computer is awake."
          >
            <Select
              value={missedPolicy}
              onChange={(event) =>
                setMissedPolicy(event.target.value === "run-once" ? "run-once" : "skip")
              }
            >
              <option value="skip">Skip if Slopify was closed</option>
              <option value="run-once">Run once when Slopify reopens</option>
            </Select>
          </Field>
          <Field
            label="Spend ceiling per run (US$, optional)"
            id="schedule-spend"
            help="In dollars, such as 5 or 2.50. A run that could cost more, or can't be priced, doesn't start. Empty means no ceiling."
            error={problems.spend}
          >
            <Input
              inputMode="decimal"
              value={spendLimit}
              onChange={(event) => setSpendLimit(event.target.value)}
              placeholder="10.00"
            />
          </Field>
          <div id="schedule-topics" tabIndex={-1} className="min-w-0 min-[700px]:col-span-2">
            <TopicFields
              queue={queue}
              onQueue={setQueue}
              context={context}
              onKeyword={setTopicKeyword}
              onValue={(name, value) => setFixed((current) => ({ ...current, [name]: value }))}
              loading={templateId !== "" && template.isPending}
              exportName={name}
            />
            {problems.topics === undefined ? null : (
              <p className="sl-field__error m-0 mt-2">{problems.topics}</p>
            )}
          </div>
          <ReleaseFields
            releases={releases}
            saved={editing?.releases}
            onReleases={setReleases}
            runDays={runDays}
            shorts={shortCount}
            once={kind === "once"}
            timezone={timezone}
          />
          <GenerationFields
            problems={problems}
            brief={brief}
            onBrief={setBrief}
            generation={generation}
            onGeneration={setGeneration}
            scoring={scoring}
            onScoring={setScoring}
            templateLlm={form?.llm}
          />
        </fieldset>
        <div className="sticky bottom-0 z-10 mt-6 flex flex-wrap gap-2 border-t border-line bg-ground py-3 max-md:bottom-[68px]">
          <Button
            type="submit"
            variant="primary"
            disabled={pending || saving || (options.length === 0 && !uncertain)}
          >
            {saving
              ? "Saving…"
              : uncertain
                ? "Retry save"
                : editing
                  ? "Save changes"
                  : "Save schedule"}
          </Button>
          <Button variant="quiet" disabled={saving || uncertain} onClick={onCancel}>
            {editing ? "Cancel editing" : "Cancel"}
          </Button>
        </div>
      </form>
    </section>
  );
}

const localZone = browserZone();
