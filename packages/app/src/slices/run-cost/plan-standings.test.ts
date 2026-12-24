import { expect, it } from "vitest";
import { fixedClock } from "../../kernel/clock.fake.js";
import { openDb } from "../../kernel/db/index.js";
import { migrate } from "../../kernel/db/migrate.js";
import { weekSummary } from "./week.js";

const read = "2026-10-17T12:05:00.000Z";

// The allowance is back once a window resets, so its old percent would only alarm.
it("forgets a plan window once it has reset, and keeps the one still running", () => {
  const db = openDb(":memory:");
  migrate(db, fixedClock(read));
  db.prepare(
    "INSERT INTO projects (id,title,format,config,created_at,updated_at) VALUES ('p','p','16:9','{}',?,?)",
  ).run(read, read);
  db.prepare(
    "INSERT INTO plan_limit_readings (id, project_id, account, reading_json, created_at) VALUES ('r1', 'p', 'codex', ?, ?)",
  ).run(
    JSON.stringify({
      after: [
        { kind: "five_hour", usedPercent: 90, resetsAt: "2026-10-17T15:00:00.000Z" },
        { kind: "weekly", usedPercent: 85, resetsAt: "2026-10-20T12:00:00.000Z" },
      ],
    }),
    read,
  );
  const plansAt = (now: string) =>
    weekSummary(db, "2026-10-13T00:00:00.000Z", undefined, new Date(now)).plans;
  expect(plansAt(read)).toEqual([
    {
      account: "codex",
      name: "Codex",
      weeklyPercent: 85,
      fiveHourPercent: 90,
      weeklyResetsAt: "2026-10-20T12:00:00.000Z",
      readAt: read,
    },
  ]);
  expect(plansAt("2026-10-17T15:00:00.000Z")).toMatchObject([
    { weeklyPercent: 85, fiveHourPercent: null },
  ]);
  expect(plansAt("2026-10-21T09:00:00.000Z")).toEqual([]);
});
