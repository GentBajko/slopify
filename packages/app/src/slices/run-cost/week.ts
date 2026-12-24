import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  type LimitWindow,
  type PlanAccount,
  planAccountNames,
  planAccounts,
} from "../../kernel/ports/plan-limits.js";
import { defaultChannelId } from "../channels/model.js";
import { projectChannels } from "../channels/repo.js";
import { notTemplateSample, templateSampleProjects } from "../template-studio/repo.js";

// Home's "This week": how many videos were made since a moment, what the provider calls cost,
// what the plan-billed ones would have cost through the API, and where each CLI plan's windows
// stand now. Read from the same stored calls the Run cost tab reads, plus the calls made for a
// schedule, channel or design rather than a project (topics, episode summaries, cast pictures,
// design pictures and artwork);
// nothing is estimated.

export interface PlanStanding {
  readonly account: PlanAccount;
  readonly name: string;
  // The last reading the CLI gave, in percent of the window; null when it never reported one,
  // or when the window has reset since.
  readonly weeklyPercent: number | null;
  readonly fiveHourPercent: number | null;
  readonly weeklyResetsAt: string | null;
  readonly readAt: string;
}

export interface WeekSummary {
  readonly since: string;
  readonly videos: number;
  readonly calls: number;
  readonly cost: number;
  // Calls with no known price, counted rather than read as free.
  readonly unpriced: number;
  // What the template studio's samples and bake-offs cost, part of `cost` for the whole account
  // and never part of a channel's: a sample is no channel's video.
  readonly studioCost: number;
  // What the plan-billed calls would have cost through the API; null when there were none.
  readonly apiEquivalent: number | null;
  readonly plans: readonly PlanStanding[];
}

const usageRow = z.object({
  project_id: z.string(),
  on_plan: z.number(),
  cost: z.number().nullable(),
  api_cost: z.number().nullable(),
});
const standaloneRow = z.object({
  channel_id: z.string(),
  on_plan: z.number(),
  cost: z.number().nullable(),
  api_cost: z.number().nullable(),
});
const windowSchema = z.object({
  kind: z.enum(["five_hour", "weekly", "other"]),
  usedPercent: z.number(),
  resetsAt: z.string().nullable(),
});
const readingSchema = z.object({
  before: z.array(windowSchema).optional(),
  after: z.array(windowSchema).optional(),
});

// `channelId` narrows the counts to one channel: its projects, and the calls made for its
// schedules and itself. Plan standings are the account's whole allowance, which every channel
// shares, so they are never narrowed.
export function weekSummary(
  db: DatabaseSync,
  since: string,
  channelId?: string,
  now: Date = new Date(),
): WeekSummary {
  const known = channelId === undefined ? undefined : knownChannels(db);
  const channels = channelId === undefined ? undefined : projectChannels(db);
  const projectInScope = (projectId: string): boolean =>
    channels === undefined || (channels.get(projectId) ?? defaultChannelId) === channelId;
  let calls = 0;
  let cost = 0;
  let unpriced = 0;
  let apiEquivalent: number | null = null;
  const count = (row: z.infer<typeof standaloneRow> | z.infer<typeof usageRow>): void => {
    calls += 1;
    cost += row.cost ?? 0;
    if (row.cost === null) unpriced += 1;
    if (row.on_plan === 1) apiEquivalent = (apiEquivalent ?? 0) + (row.api_cost ?? 0);
  };
  let studioCost = 0;
  const hidden = templateSampleProjects(db);
  for (const raw of db
    .prepare("SELECT project_id, on_plan, cost, api_cost FROM provider_usage WHERE created_at >= ?")
    .all(since)) {
    const row = usageRow.parse(raw);
    if (hidden.has(row.project_id)) {
      if (channelId !== undefined) continue;
      studioCost += row.cost ?? 0;
    } else if (!projectInScope(row.project_id)) continue;
    count(row);
  }
  // A sample or bake-off copy removed since keeps what it was charged here.
  if (channelId === undefined)
    for (const raw of db
      .prepare("SELECT cost FROM template_studio_spend WHERE created_at >= ?")
      .all(since)) {
      const spent = z.object({ cost: z.number() }).parse(raw).cost;
      studioCost += spent;
      count({ channel_id: "", on_plan: 0, cost: spent, api_cost: null });
    }
  for (const raw of db
    .prepare(
      "SELECT channel_id, on_plan, cost, api_cost FROM standalone_usage WHERE created_at >= ?",
    )
    .all(since)) {
    const row = standaloneRow.parse(raw);
    // A channel deleted since counts under the default channel, as its projects do.
    const channel =
      known === undefined || known.has(row.channel_id) ? row.channel_id : defaultChannelId;
    if (channelId === undefined || channel === channelId) count(row);
  }
  // A video is made when its file lands; a remade video counts again, as it was made again.
  // A template's studio sample is no video of the person's (its spend still counts above).
  const videos = db
    .prepare(
      `SELECT project_id FROM outputs WHERE role = 'video' AND created_at >= ? AND ${notTemplateSample("outputs", "project_id")}`,
    )
    .all(since)
    .filter((row) => projectInScope(String(row.project_id))).length;
  return {
    since,
    videos,
    calls,
    cost,
    unpriced,
    studioCost,
    apiEquivalent,
    plans: planStandings(db, now),
  };
}

function knownChannels(db: DatabaseSync): ReadonlySet<string> {
  return new Set(
    db
      .prepare("SELECT id FROM channels")
      .all()
      .map((row) => String(row.id)),
  );
}

// The allowance is back once a window resets, so a reading from before it says nothing now.
function planStandings(db: DatabaseSync, now: Date): PlanStanding[] {
  return planAccounts.flatMap((account): PlanStanding[] => {
    const rows = db
      .prepare(
        `SELECT reading_json, created_at FROM (
           SELECT reading_json, created_at, rowid AS n, 0 AS source FROM plan_limit_readings WHERE account = ?
           UNION ALL
           SELECT reading_json, created_at, rowid AS n, 1 AS source FROM standalone_usage WHERE account = ? AND reading_json IS NOT NULL
         ) ORDER BY created_at DESC, source DESC, n DESC LIMIT 20`,
      )
      .all(account, account);
    for (const raw of rows) {
      const row = z.object({ reading_json: z.string(), created_at: z.string() }).parse(raw);
      const parsed = readingSchema.safeParse(JSON.parse(row.reading_json));
      if (!parsed.success) continue;
      const windows: readonly LimitWindow[] = parsed.data.after?.length
        ? parsed.data.after
        : (parsed.data.before ?? []);
      if (windows.length === 0) continue;
      const running = windows.filter(
        (window) => window.resetsAt === null || Date.parse(window.resetsAt) > now.getTime(),
      );
      if (running.length === 0) return [];
      const weekly = running.find((window) => window.kind === "weekly");
      const fiveHour = running.find((window) => window.kind === "five_hour");
      return [
        {
          account,
          name: planAccountNames[account],
          weeklyPercent: weekly?.usedPercent ?? null,
          fiveHourPercent: fiveHour?.usedPercent ?? null,
          weeklyResetsAt: weekly?.resetsAt ?? null,
          readAt: row.created_at,
        },
      ];
    }
    return [];
  });
}
