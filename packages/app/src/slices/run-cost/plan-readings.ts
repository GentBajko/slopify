import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  type PlanAccount,
  planAccountNames,
  planAccountOf,
  planAccounts,
} from "../../kernel/ports/plan-limits.js";
import {
  type AccountCall,
  beforeGapMs,
  type CallReading,
  firstAtLeast,
  type PlanWindowUse,
  windowUse,
} from "./plan-use.js";

export interface PlanUse {
  readonly account: PlanAccount;
  readonly name: string;
  readonly calls: number;
  // False when the CLI reported no windows at all for this run (e.g. through the Docker
  // host bridge): the tab says so rather than guessing.
  readonly reported: boolean;
  readonly windows: readonly PlanWindowUse[];
}

const windowSchema = z.object({
  kind: z.enum(["five_hour", "weekly", "other"]),
  usedPercent: z.number(),
  resetsAt: z.string().nullable(),
});
// `usageId` names the call's provider_usage row; readings stored before it was kept lack it.
export const readingSchema = z.object({
  before: z.array(windowSchema).optional(),
  after: z.array(windowSchema).optional(),
  usageId: z.string().optional(),
});

const callRow = z.object({
  id: z.string(),
  provider: z.string(),
  tokens_in: z.number().nullable(),
  tokens_out: z.number().nullable(),
  wall_ms: z.number(),
  created_at: z.string(),
});
const readingRow = z.object({
  id: z.string(),
  account: z.string().nullable(),
  reading_json: z.string().nullable(),
  created_at: z.string(),
});

function callOf(row: z.infer<typeof callRow>): AccountCall {
  const endMs = Date.parse(row.created_at);
  return {
    id: row.id,
    startMs: endMs - row.wall_ms,
    endMs,
    tokens:
      row.tokens_in === null && row.tokens_out === null
        ? null
        : (row.tokens_in ?? 0) + (row.tokens_out ?? 0),
  };
}

function parseReading(json: string | null): z.infer<typeof readingSchema> | undefined {
  if (json === null) return undefined;
  const parsed = readingSchema.safeParse(JSON.parse(json));
  return parsed.success ? parsed.data : undefined;
}

function readingOf(
  stored: z.infer<typeof readingSchema>,
  usageId: string | undefined,
  createdAt: string,
  calls: ReadonlyMap<string, AccountCall>,
): CallReading {
  const call = usageId === undefined ? undefined : calls.get(usageId);
  const at = Date.parse(createdAt);
  return {
    usageId: call === undefined ? null : call.id,
    startMs: call?.startMs ?? at,
    endMs: call?.endMs ?? at,
    tokens: call?.tokens ?? null,
    before: stored.before,
    after: stored.after,
  };
}

export function planUses(
  db: DatabaseSync,
  projectId: string,
  providers: readonly string[],
): PlanUse[] {
  const ownCalls = db
    .prepare(
      "SELECT id, provider, tokens_in, tokens_out, wall_ms, created_at FROM provider_usage WHERE project_id = ?",
    )
    .all(projectId)
    .map((row) => callRow.parse(row));
  const ownReadings = db
    .prepare(
      "SELECT id, account, reading_json, created_at FROM plan_limit_readings WHERE project_id = ? ORDER BY created_at, rowid",
    )
    .all(projectId)
    .map((row) => readingRow.parse(row));
  const beside = callsBeside(db, ownCalls, providers);
  return planAccounts.flatMap((account): PlanUse[] => {
    const calls = providers.filter((provider) => planAccountOf(provider) === account).length;
    if (calls === 0) return [];
    const mine = ownReadings.filter((row) => row.account === account);
    const byId = new Map<string, AccountCall>();
    for (const row of beside.calls)
      if (planAccountOf(row.provider) === account) byId.set(row.id, callOf(row));
    const own = mine.flatMap((row): CallReading[] => {
      const stored = parseReading(row.reading_json);
      if (stored === undefined || (!stored.before?.length && !stored.after?.length)) return [];
      return [readingOf(stored, stored.usageId, row.created_at, byId)];
    });
    return [
      {
        account,
        name: planAccountNames[account],
        calls,
        reported: own.length > 0,
        windows: windowUse(own, {
          calls: [...byId.values()],
          readings: otherReadings(db, account, projectId, own, byId, beside),
        }),
      },
    ];
  });
}

interface CallsBeside {
  readonly calls: readonly z.infer<typeof callRow>[];
  readonly standalone: readonly unknown[];
  // The stretch their readings were stored in.
  readonly since: string;
  readonly until: string;
}

// Every call, from any project or schedule, that can say something about this project's own:
// one that ended after the first of them began (less the gap an after-only call may look back)
// and began before the last of them ended. The bounds are SQLite's to apply: the rest of a long
// install's calls, most of its history, would only be read to be dropped, and an open project
// page asks for this again and again while its run goes on.
function callsBeside(
  db: DatabaseSync,
  ownCalls: readonly z.infer<typeof callRow>[],
  providers: readonly string[],
): CallsBeside {
  const own = ownCalls.map(callOf);
  if (own.length === 0 || providers.every((provider) => planAccountOf(provider) === undefined))
    return { calls: [], standalone: [], since: "", until: "" };
  const since = new Date(least(own.map((call) => call.startMs)) - beforeGapMs).toISOString();
  const last = new Date(most(own.map((call) => call.endMs))).toISOString();
  const began = "(created_at <= ? OR unixepoch(created_at,'subsec')*1000 - wall_ms <= ?)";
  const bounds = [since, last, Date.parse(last)] as const;
  const calls = db
    .prepare(
      `SELECT id, provider, tokens_in, tokens_out, wall_ms, created_at FROM provider_usage WHERE created_at >= ? AND ${began}`,
    )
    .all(...bounds)
    .map((row) => callRow.parse(row));
  const standalone = db
    .prepare(
      `SELECT id, provider, tokens_in, tokens_out, wall_ms, created_at, account, reading_json FROM standalone_usage WHERE created_at >= ? AND ${began}`,
    )
    .all(...bounds);
  const all = [...calls, ...standalone.map((raw) => callRow.parse(raw))];
  // A reading is stored with its call, so the latest call kept bounds the readings too; the
  // second is for a reading stored just after its call.
  const until = new Date(most(all.map((call) => Date.parse(call.created_at))) + 1000);
  return { calls: all, standalone, since, until: until.toISOString() };
}

// The account's readings from other calls, for the own calls that say no "before" of their own
// (`plan-use.ts`): only those with a point in the gap before such a call are read, or none.
function otherReadings(
  db: DatabaseSync,
  account: PlanAccount,
  projectId: string,
  own: readonly CallReading[],
  byId: ReadonlyMap<string, AccountCall>,
  beside: CallsBeside,
): readonly CallReading[] {
  const starts = own
    .filter((one) => one.after?.some((after) => !one.before?.some((it) => it.kind === after.kind)))
    .map((one) => one.startMs)
    .toSorted((left, right) => left - right);
  if (starts.length === 0) return [];
  const within = (atMs: number): boolean => {
    const next = starts[firstAtLeast(starts, atMs)];
    return next !== undefined && next - beforeGapMs <= atMs;
  };
  const readings: CallReading[] = [];
  const add = (row: z.infer<typeof readingRow>, usageId: string | undefined): void => {
    const call = usageId === undefined ? undefined : byId.get(usageId);
    if (!within(Date.parse(row.created_at)) && (call === undefined || !within(call.startMs)))
      return;
    const stored = parseReading(row.reading_json);
    if (stored !== undefined) readings.push(readingOf(stored, usageId, row.created_at, byId));
  };
  for (const raw of db
    .prepare(
      "SELECT id, account, reading_json, created_at, json_extract(reading_json,'$.usageId') AS usage_id FROM plan_limit_readings WHERE account = ? AND project_id != ? AND created_at >= ? AND created_at <= ?",
    )
    .all(account, projectId, beside.since, beside.until))
    add(readingRow.parse(raw), typeof raw.usage_id === "string" ? raw.usage_id : undefined);
  for (const raw of beside.standalone) {
    const row = readingRow.parse(raw);
    if (row.account === account) add(row, row.id);
  }
  return readings;
}

const least = (all: readonly number[]): number =>
  all.reduce((one, other) => Math.min(one, other), Number.POSITIVE_INFINITY);
const most = (all: readonly number[]): number =>
  all.reduce((one, other) => Math.max(one, other), Number.NEGATIVE_INFINITY);
