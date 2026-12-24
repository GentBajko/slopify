import type { Cadence } from "@app/slices/schedules/calendar.js";
import type { Dispatch, ReactElement, SetStateAction } from "react";
import { Field, HelpLine, Input, Select } from "@/components/kit/field";
import { helpScope } from "@/components/kit/info-tip";
import type { ScheduleProblems } from "./form-checks";

const dayOptions = [
  [1, "Mon"],
  [2, "Tue"],
  [3, "Wed"],
  [4, "Thu"],
  [5, "Fri"],
  [6, "Sat"],
  [0, "Sun"],
] as const;

export interface CadenceDraft {
  // Design schedules (Ahead of each date) are made in their design template's editor.
  readonly kind: Exclude<Cadence["kind"], "by-date">;
  readonly onceAt: string;
  readonly time: string;
  readonly days: readonly number[];
}

// When a schedule runs: every day, on weekdays, or once.
export function CadenceFields({
  cadence: { kind, onceAt, time, days },
  onChange,
  onDays,
  problems,
}: {
  readonly cadence: CadenceDraft;
  readonly onChange: (change: Partial<Omit<CadenceDraft, "days">>) => void;
  readonly onDays: Dispatch<SetStateAction<readonly number[]>>;
  readonly problems: ScheduleProblems;
}): ReactElement {
  return (
    <>
      <Field label="How often" id="schedule-cadence" help="Each run makes one project.">
        <Select
          value={kind}
          onChange={(event) =>
            onChange({
              kind:
                event.target.value === "once"
                  ? "once"
                  : event.target.value === "weekly"
                    ? "weekly"
                    : "daily",
            })
          }
        >
          <option value="daily">Every day</option>
          <option value="weekly">Selected weekdays</option>
          <option value="once">One time</option>
        </Select>
      </Field>
      {kind === "once" ? (
        <Field
          label="Run at"
          id="schedule-once"
          help="In the timezone below. The schedule is done once this run starts."
          error={problems.once}
        >
          <Input
            required
            type="datetime-local"
            value={onceAt}
            onChange={(event) => onChange({ onceAt: event.target.value })}
          />
        </Field>
      ) : (
        <Field
          label="Local time"
          id="schedule-time"
          help="In the timezone below."
          error={problems.time}
        >
          <Input
            required
            type="time"
            value={time}
            onChange={(event) => onChange({ time: event.target.value })}
          />
        </Field>
      )}
      {kind === "weekly" ? (
        <fieldset
          id="schedule-weekdays"
          className="m-0 min-w-0 border-0 p-0"
          aria-invalid={problems.weekdays !== undefined}
          aria-describedby={problems.weekdays === undefined ? undefined : "schedule-weekdays-error"}
          {...helpScope}
        >
          <legend className="sl-field__label mb-2">Weekdays</legend>
          <div className="flex flex-wrap gap-3">
            {dayOptions.map(([value, label]) => (
              <label key={value} className="inline-flex items-center gap-1 text-small">
                <input
                  type="checkbox"
                  checked={days.includes(value)}
                  onChange={(event) =>
                    onDays((current) =>
                      event.target.checked
                        ? [...current, value]
                        : current.filter((day) => day !== value),
                    )
                  }
                />
                {label}
              </label>
            ))}
          </div>
          <HelpLine className="mt-1">Each ticked day makes one project a week.</HelpLine>
          {problems.weekdays === undefined ? null : (
            <p id="schedule-weekdays-error" className="sl-field__error m-0 mt-1">
              {problems.weekdays}
            </p>
          )}
        </fieldset>
      ) : (
        <div />
      )}
    </>
  );
}
