import type {
  ScheduleCreate,
  ScheduleRun,
  ScheduleSummary,
  ScheduleUpdate,
} from "@app/slices/schedules/model.js";
import {
  type Calendar,
  calendarSchema,
  type HeldTopic,
  heldTopicSchema,
  scheduleRunSchema,
  scheduleSummarySchema,
} from "@app/slices/schedules/schema.js";
import type { UseQueryOptions } from "@tanstack/react-query";
import { z } from "zod";
import type { Api } from "@/api";
import { jsonRequest, type Reply, replyOf } from "@/http";
import { keys } from "@/queries";

const summaryBody = z.object({ schedules: z.array(scheduleSummarySchema) });
// Each scored topic's score and reasons, by `topicKey`; a server from before scoring sends none.
const scoresBody = z
  .record(z.string(), z.object({ score: z.number(), reasons: z.array(z.string()) }))
  .default({});
export type TopicScores = z.infer<typeof scoresBody>;
const detailBody = z.object({
  schedule: scheduleSummarySchema,
  runs: z.array(scheduleRunSchema),
  scores: scoresBody,
});
const root = (api: Api): string => `${api.origin}/api/schedules`;

export type ScheduleReply<T> = Reply<T>;

export const schedulesKey = ["schedules"] as const;

export function schedulesQuery(api: Api): UseQueryOptions<readonly ScheduleSummary[]> {
  return {
    queryKey: schedulesKey,
    queryFn: async () => {
      const reply = await replyOf(await api.fetch(root(api)), summaryBody);
      if (!reply.ok) throw new Error(reply.message);
      return reply.value.schedules;
    },
    refetchInterval: 30_000,
  };
}

export const scheduleDetailKey = (id: string) => ["schedule", id] as const;

// One schedule's runs and its topics' scores; Schedules → the picked schedule reads it.
export function scheduleDetailQuery(api: Api, id: string) {
  return {
    queryKey: scheduleDetailKey(id),
    queryFn: async () => {
      const reply = await readSchedule(api, id);
      if (!reply.ok) throw new Error(reply.message);
      return reply.value;
    },
    refetchInterval: 30_000,
  };
}

export async function readSchedule(
  api: Api,
  id: string,
): Promise<
  ScheduleReply<{
    readonly schedule: ScheduleSummary;
    readonly runs: readonly ScheduleRun[];
    readonly scores: TopicScores;
  }>
> {
  return replyOf(await api.fetch(`${root(api)}/${encodeURIComponent(id)}`), detailBody);
}

export async function createSchedule(
  api: Api,
  input: ScheduleCreate,
): Promise<ScheduleReply<ScheduleSummary>> {
  return replyOf(await api.fetch(root(api), jsonRequest("POST", input)), scheduleSummarySchema);
}

export async function updateSchedule(
  api: Api,
  id: string,
  input: Omit<ScheduleUpdate, "id">,
): Promise<ScheduleReply<ScheduleSummary>> {
  return replyOf(
    await api.fetch(`${root(api)}/${encodeURIComponent(id)}`, jsonRequest("PUT", input)),
    scheduleSummarySchema,
  );
}

export async function scheduleAction(
  api: Api,
  id: string,
  action: "pause" | "resume" | "cancel",
  baseVersion: number,
): Promise<ScheduleReply<ScheduleSummary>> {
  return replyOf(
    await api.fetch(
      `${root(api)}/${encodeURIComponent(id)}/${action}`,
      jsonRequest("POST", { baseVersion }),
    ),
    scheduleSummarySchema,
  );
}

export async function deleteSchedule(
  api: Api,
  id: string,
  baseVersion: number,
): Promise<ScheduleReply<{ readonly deleted: true }>> {
  return replyOf(
    await api.fetch(
      `${root(api)}/${encodeURIComponent(id)}`,
      jsonRequest("DELETE", { baseVersion }),
    ),
    z.object({ deleted: z.literal(true) }),
  );
}

// Topic generation and the held topics waiting for approval.
const heldBody = z.object({ topics: z.array(heldTopicSchema) });

export const heldTopicsKey = (id: string) => ["schedule", id, "held-topics"] as const;

export async function readHeldTopics(
  api: Api,
  id: string,
): Promise<ScheduleReply<readonly HeldTopic[]>> {
  const reply = await replyOf(
    await api.fetch(`${root(api)}/${encodeURIComponent(id)}/topics/held`),
    heldBody,
  );
  return reply.ok ? { ok: true, value: reply.value.topics } : reply;
}

const topicPath = (api: Api, id: string, rest: string): string =>
  `${root(api)}/${encodeURIComponent(id)}/topics/${rest}`;

// Rescore: every queued and held topic scored again and put in score order.
export async function rescoreTopics(api: Api, id: string): Promise<ScheduleReply<ScheduleSummary>> {
  return replyOf(
    await api.fetch(topicPath(api, id, "score"), jsonRequest("POST", {})),
    scheduleSummarySchema,
  );
}

export async function generateTopicsNow(
  api: Api,
  id: string,
): Promise<ScheduleReply<{ readonly started: true }>> {
  return replyOf(
    await api.fetch(topicPath(api, id, "generate"), jsonRequest("POST", {})),
    z.object({ started: z.literal(true) }),
  );
}

// Prepare a queued topic now: everything but the video, which its scheduled day renders.
export async function prepareTopic(
  api: Api,
  id: string,
  topic: string,
): Promise<ScheduleReply<{ readonly projectId: string; readonly title: string }>> {
  return replyOf(
    await api.fetch(topicPath(api, id, "prepare"), jsonRequest("POST", { topic })),
    z.object({ projectId: z.string(), title: z.string() }),
  );
}

export async function approveHeldTopic(
  api: Api,
  id: string,
  topicId: string,
  title?: string,
): Promise<ScheduleReply<ScheduleSummary>> {
  return replyOf(
    await api.fetch(
      topicPath(api, id, `held/${encodeURIComponent(topicId)}/approve`),
      jsonRequest("POST", title === undefined ? {} : { title }),
    ),
    scheduleSummarySchema,
  );
}

export async function approveAllHeldTopics(
  api: Api,
  id: string,
): Promise<ScheduleReply<ScheduleSummary>> {
  return replyOf(
    await api.fetch(topicPath(api, id, "held/approve-all"), jsonRequest("POST", {})),
    scheduleSummarySchema,
  );
}

// Approve selected: the chosen held topics join the end of the queue in one save.
export async function approveHeldTopicsById(
  api: Api,
  id: string,
  ids: readonly string[],
): Promise<ScheduleReply<ScheduleSummary>> {
  return replyOf(
    await api.fetch(topicPath(api, id, "held/approve"), jsonRequest("POST", { ids })),
    scheduleSummarySchema,
  );
}

// Reject selected, and Reject all as the ids it showed: all of them or none.
export async function rejectHeldTopics(
  api: Api,
  id: string,
  ids: readonly string[],
): Promise<ScheduleReply<ScheduleSummary>> {
  return replyOf(
    await api.fetch(topicPath(api, id, "held/reject"), jsonRequest("POST", { ids })),
    scheduleSummarySchema,
  );
}

// Undo for a rejection: the topics wait again with the keywords they had.
export async function restoreHeldTopics(
  api: Api,
  id: string,
  topics: readonly Pick<HeldTopic, "id" | "values">[],
): Promise<ScheduleReply<ScheduleSummary>> {
  return replyOf(
    await api.fetch(
      topicPath(api, id, "held/restore"),
      jsonRequest("POST", {
        topics: topics.map((topic) => ({ id: topic.id, values: topic.values })),
      }),
    ),
    scheduleSummarySchema,
  );
}

export async function rejectHeldTopic(
  api: Api,
  id: string,
  topicId: string,
): Promise<ScheduleReply<ScheduleSummary>> {
  return replyOf(
    await api.fetch(
      topicPath(api, id, `held/${encodeURIComponent(topicId)}/reject`),
      jsonRequest("POST", {}),
    ),
    scheduleSummarySchema,
  );
}

// `values` replaces the keywords the topic sets; left out, it keeps them.
export async function editHeldTopic(
  api: Api,
  id: string,
  topicId: string,
  title: string,
  values?: Readonly<Record<string, string>>,
): Promise<ScheduleReply<HeldTopic>> {
  return replyOf(
    await api.fetch(
      topicPath(api, id, `held/${encodeURIComponent(topicId)}`),
      jsonRequest("PUT", values === undefined ? { title } : { title, values }),
    ),
    heldTopicSchema,
  );
}

// Reordering a queue, which is also what reorders the calendar.
export async function moveTopic(
  api: Api,
  id: string,
  input: { readonly baseVersion: number; readonly from: number; readonly to: number },
): Promise<ScheduleReply<ScheduleSummary>> {
  return replyOf(
    await api.fetch(topicPath(api, id, "move"), jsonRequest("POST", input)),
    scheduleSummarySchema,
  );
}

// The whole queue as the schedule page's inline list edits it; nothing else about the schedule
// changes.
export async function replaceTopics(
  api: Api,
  id: string,
  input: { readonly baseVersion: number; readonly items: ScheduleSummary["items"] },
): Promise<ScheduleReply<ScheduleSummary>> {
  return replyOf(
    await api.fetch(`${root(api)}/${encodeURIComponent(id)}/topics`, jsonRequest("PUT", input)),
    scheduleSummarySchema,
  );
}

export async function transferTopic(
  api: Api,
  id: string,
  input: {
    readonly baseVersion: number;
    readonly index: number;
    readonly targetId: string;
    readonly position?: number;
  },
): Promise<ScheduleReply<{ readonly source: ScheduleSummary; readonly target: ScheduleSummary }>> {
  return replyOf(
    await api.fetch(topicPath(api, id, "transfer"), jsonRequest("POST", input)),
    z.object({ source: scheduleSummarySchema, target: scheduleSummarySchema }),
  );
}

export const calendarKey = keys.calendar;

export function calendarQuery(api: Api, from: string, to: string): UseQueryOptions<Calendar> {
  return {
    queryKey: [...calendarKey, from, to],
    queryFn: async () => {
      const query = new URLSearchParams({ from, to });
      const reply = await replyOf(
        await api.fetch(`${api.origin}/api/calendar?${query.toString()}`),
        calendarSchema,
      );
      if (!reply.ok) throw new Error(reply.message);
      return reply.value;
    },
    refetchInterval: 30_000,
  };
}
