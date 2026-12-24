import type { PlayDraftDocument } from "../play-drafts/schema.js";
import { nextOccurrence } from "../schedules/calendar.js";
import type { ScheduleSummary } from "../schedules/schema.js";
import { renderedTitle } from "../schedules/topic-list.js";

// The Schedule sample: the next runs of every schedule that runs the template, with the titles
// their queued topics fill, and what they cost a month at the high estimate. A paused schedule
// still uses the template: its runs are listed marked paused (as the calendar shows them), and
// it costs nothing a month until it is resumed, when it would cost what `paused` says.

export interface UpcomingRun {
  readonly at: string;
  readonly scheduleId: string;
  readonly scheduleName: string;
  readonly title: string;
  // False when the queue has run out by then: the run waits for a topic, or writes one.
  readonly topic: boolean;
  // Its schedule is paused: the run happens only once the schedule is resumed.
  readonly paused: boolean;
}

export function upcomingRuns(
  schedules: readonly ScheduleSummary[],
  document: PlayDraftDocument,
  now: Date,
  count = 5,
): readonly UpcomingRun[] {
  const runs: UpcomingRun[] = [];
  for (const schedule of schedules) {
    if (schedule.status !== "active" && schedule.status !== "paused") continue;
    let after = now;
    for (let index = 0; index < count; index++) {
      const at = nextOccurrence(schedule.cadence, schedule.timezone, after);
      if (at === null) break;
      const topic = schedule.items[index];
      runs.push({
        at: at.toISOString(),
        scheduleId: schedule.id,
        scheduleName: schedule.name,
        title:
          topic === undefined && schedule.topicKeyword !== null
            ? document.form.title
            : renderedTitle(document.form, schedule, topic).trim() || document.form.title,
        topic: topic !== undefined,
        paused: schedule.status === "paused",
      });
      after = new Date(at.getTime() + 1);
    }
  }
  return runs.toSorted((a, b) => a.at.localeCompare(b.at)).slice(0, count);
}

// How many runs a schedule makes in an average month; a paused one's are counted only
// `asResumed`.
export function runsPerMonth(schedule: ScheduleSummary, now: Date, asResumed = false): number {
  if (schedule.status !== "active" && !(asResumed && schedule.status === "paused")) return 0;
  const { cadence } = schedule;
  if (cadence.kind === "daily") return 365.25 / 12;
  if (cadence.kind === "weekly") return (cadence.days.length * 365.25) / 12 / 7;
  const at = nextOccurrence(cadence, schedule.timezone, now);
  return at !== null && at.getTime() - now.getTime() <= 30 * 24 * 60 * 60 * 1000 ? 1 : 0;
}

// One run's cost as Play's review prices it: the high estimate, how many steps have no price
// and those steps' names ("Narration descriptions": how many is known once the article is
// written). A string when the run couldn't be priced: why, in a sentence.
export type RunPrice =
  | {
      readonly high: number;
      readonly unknown: number;
      readonly unpriced?: readonly string[] | undefined;
    }
  | string;

export interface MonthlyCost {
  readonly runs: number;
  readonly high: number;
  readonly unknown: number;
  // The steps with no price, by name, once each: not counted in `high`.
  readonly unpriced: readonly string[];
  // Why a schedule's run couldn't be priced, when one couldn't.
  readonly problem: string | null;
  // The paused schedules that use the template, and what they would cost a month resumed (at
  // the high estimate). `unknown` and `problem` say what `high` leaves out, as they do above.
  readonly paused: {
    readonly schedules: number;
    readonly runs: number;
    readonly high: number;
    readonly unknown: number;
    readonly problem: string | null;
  };
}

// The runs a month of some schedules and what they cost, with what couldn't be priced.
function monthOf(
  schedules: readonly ScheduleSummary[],
  prices: ReadonlyMap<string, RunPrice>,
  now: Date,
  asResumed: boolean,
) {
  let runs = 0;
  let high = 0;
  let unknown = 0;
  const unpriced = new Set<string>();
  let problem: string | null = null;
  for (const schedule of schedules) {
    const perMonth = runsPerMonth(schedule, now, asResumed);
    runs += perMonth;
    const price = prices.get(schedule.id);
    if (price === undefined || typeof price === "string") {
      unknown += 1;
      problem ??=
        price === undefined
          ? `The cost of the runs of ${schedule.name} isn't worked out yet: it is, with the free samples.`
          : `The runs of ${schedule.name} couldn't be priced: ${price} Fix it here, then press Save.`;
      continue;
    }
    high += price.high * perMonth;
    unknown += price.unknown;
    for (const stage of price.unpriced ?? []) unpriced.add(stage);
  }
  return {
    runs: Math.round(runs * 10) / 10,
    high: Math.round(high * 100) / 100,
    unknown,
    unpriced: [...unpriced],
    problem,
  };
}

export function monthlyCost(
  schedules: readonly ScheduleSummary[],
  prices: ReadonlyMap<string, RunPrice>,
  now: Date,
): MonthlyCost | null {
  const active = schedules.filter((schedule) => schedule.status === "active");
  const stopped = schedules.filter((schedule) => schedule.status === "paused");
  if (active.length === 0 && stopped.length === 0) return null;
  const { runs, high, unknown, problem } = monthOf(stopped, prices, now, true);
  return {
    ...monthOf(active, prices, now, false),
    paused: { schedules: stopped.length, runs, high, unknown, problem },
  };
}
