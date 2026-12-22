import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { Catalogue } from "../../catalog/schema.js";
import { fixedClock } from "../../kernel/clock.fake.js";
import { openDb } from "../../kernel/db/index.js";
import { migrate } from "../../kernel/db/migrate.js";
import { ulidIds } from "../../kernel/ids.js";
import { createUsageMeter } from "./meter.js";
import { runCostOf } from "./panel.js";

const open: DatabaseSync[] = [];
afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

const base = {
  enabled: true,
  deprecated: false,
  source: "https://example.com",
  keywords: [],
};
const catalogue: Catalogue = {
  schemaVersion: 1,
  updatedAt: "2026-09-26",
  providers: {},
  llm: [
    {
      ...base,
      provider: "openrouter",
      id: "openai/gpt-5.6-sol",
      name: "GPT-5.6 Sol",
      pricing: { inputPerMillionTokens: 2, outputPerMillionTokens: 10 },
      llm: { webSearch: false },
    },
  ],
  tts: [
    {
      ...base,
      provider: "elevenlabs",
      id: "eleven_v3",
      name: "Eleven v3",
      pricing: { perMillionCharacters: 100 },
      tts: { maxCharacters: 5000, streaming: true },
    },
  ],
  image: [],
};

function database(): DatabaseSync {
  const db = openDb(":memory:");
  open.push(db);
  migrate(db, fixedClock("2026-09-27T10:00:00.000Z"));
  db.exec("INSERT INTO projects VALUES ('p1','Run','16:9','{}','2026-09-27','2026-09-27')");
  db.exec(
    `INSERT INTO stages (id, project_id, kind, source, state) VALUES
     ('s1','p1','article','generate','done'),
     ('s2','p1','audio','generate','done'),
     ('s3','p1','images','generate','done'),
     ('s4','p1','video','generate','done')`,
  );
  db.exec(`
    INSERT INTO project_revisions (id, project_id, config, content, fingerprints, created_at)
      VALUES ('r0','p1','{}','{}','{}','2026-09-26'), ('r1','p1','{}','{}','{}','2026-09-27');
    INSERT INTO project_heads VALUES ('p1','r1');
  `);
  // An earlier run's 4 minutes, then this run: the article, the audio with the images beside
  // it, and the render after half an hour waiting on a review.
  db.exec(
    `INSERT INTO attempts (id, stage_id, n, started_at, ended_at, revision_id) VALUES
     ('a0','s1',1,'2026-09-26T09:00:00.000Z','2026-09-26T09:04:00.000Z','r0'),
     ('a1','s1',1,'2026-09-27T10:00:00.000Z','2026-09-27T10:02:00.000Z','r1'),
     ('a2','s2',1,'2026-09-27T10:02:00.000Z','2026-09-27T10:05:00.000Z','r1'),
     ('a3','s3',1,'2026-09-27T10:03:00.000Z','2026-09-27T10:04:00.000Z','r1'),
     ('a4','s4',1,'2026-09-27T10:35:00.000Z','2026-09-27T10:36:00.000Z','r1')`,
  );
  return db;
}

describe("the Run cost tab", () => {
  // The bundled samples were made by free local stand-ins, recorded with no price.
  it("counts a sample stand-in's calls as free, never unknown", () => {
    const db = database();
    const meter = createUsageMeter({
      db,
      ids: ulidIds,
      clock: fixedClock("2026-09-27T10:03:30.000Z"),
      catalogue: () => catalogue,
    });
    meter.record({
      projectId: "p1",
      stage: "images",
      kind: "image",
      provider: "sample-artist",
      model: "codex-painted",
      images: 4,
      wallMs: 1_000,
    });
    meter.record({
      projectId: "p1",
      stage: "article",
      kind: "llm",
      provider: "sample-writer",
      model: "scripted",
      wallMs: 1_000,
    });
    expect(db.prepare("SELECT cost FROM provider_usage").all()).toEqual([{ cost: 0 }, { cost: 0 }]);
    // A sample archived before stand-ins were priced.
    db.exec("UPDATE provider_usage SET cost = NULL");
    const cost = runCostOf(db, "p1", Date.parse("2026-09-27T11:00:00.000Z"));
    expect(cost.unpriced).toBe(0);
    expect(cost.cost).toBe(0);
    expect(cost.byModel.map((row) => [row.provider, row.unpriced])).toEqual([
      ["sample-artist", 0],
      ["sample-writer", 0],
    ]);
  });

  it("adds up cost, API equivalent, usage and time per stage and per model", () => {
    const db = database();
    const meter = createUsageMeter({
      db,
      ids: ulidIds,
      clock: fixedClock("2026-09-27T10:01:00.000Z"),
      catalogue: () => catalogue,
    });
    // Two Codex calls on the plan, with the plan's weekly window read around each.
    meter.record({
      projectId: "p1",
      stage: "article",
      kind: "llm",
      provider: "codex",
      model: "gpt-5.6-sol",
      tokensIn: 100_000,
      tokensOut: 10_000,
      cachedTokens: 50_000,
      wallMs: 30_000,
      limits: {
        before: [{ kind: "weekly", usedPercent: 10, resetsAt: "2026-10-01T00:00:00.000Z" }],
        after: [{ kind: "weekly", usedPercent: 12, resetsAt: "2026-10-01T00:00:00.000Z" }],
      },
    });
    // The second call two minutes later, so neither ran beside the other.
    const later = createUsageMeter({
      db,
      ids: ulidIds,
      clock: fixedClock("2026-09-27T10:03:00.000Z"),
      catalogue: () => catalogue,
    });
    later.record({
      projectId: "p1",
      stage: "article",
      kind: "llm",
      provider: "codex",
      model: "gpt-5.6-sol",
      tokensIn: 100_000,
      tokensOut: 10_000,
      wallMs: 30_000,
      limits: {
        before: [{ kind: "weekly", usedPercent: 12, resetsAt: "2026-10-01T00:00:00.000Z" }],
        after: [{ kind: "weekly", usedPercent: 15, resetsAt: "2026-10-01T00:00:00.000Z" }],
      },
    });
    // Keyed narration, and a Claude call that reported no windows.
    meter.record({
      projectId: "p1",
      stage: "audio",
      kind: "tts",
      provider: "elevenlabs",
      model: "eleven_v3",
      characters: 20_000,
      wallMs: 60_000,
    });
    meter.record({
      projectId: "p1",
      stage: "audio",
      kind: "llm",
      provider: "claude-code",
      model: "claude-unknown",
      tokensIn: 1000,
      tokensOut: 100,
      wallMs: 5000,
    });

    const cost = runCostOf(db, "p1");
    expect(cost.cost).toBeCloseTo(2);
    expect(cost.unpriced).toBe(0);
    // 200k in and 20k out at $2/$10 per million, twice over the same tokens: 0.4 + 0.2.
    expect(cost.apiEquivalent).toBeCloseTo(0.6);
    expect(cost.apiUnpriced).toBe(1);
    expect(cost.totals).toEqual({
      tokensIn: 201_000,
      tokensOut: 20_100,
      cachedTokens: 50_000,
      characters: 20_000,
      images: 0,
      seconds: 0,
      // Both runs' working time: the images ran beside the audio, so they count once.
      wallMs: 10 * 60_000,
    });
    // This run's 6 working minutes; the half hour waiting on the review is not among them.
    expect(cost.run).toEqual({ current: true, running: false, workingMs: 6 * 60_000 });
    expect(cost.byStage.map((row) => [row.stage, row.calls, row.wallMs])).toEqual([
      ["article", 2, 6 * 60_000],
      ["audio", 2, 3 * 60_000],
      ["images", 0, 60_000],
      ["video", 0, 60_000],
    ]);
    expect(cost.byModel[0]).toMatchObject({ provider: "elevenlabs", cost: 2, onPlan: false });
    expect(cost.byModel.find((row) => row.provider === "codex")).toMatchObject({
      onPlan: true,
      calls: 2,
      cost: 0,
      apiModel: "openai/gpt-5.6-sol",
      tokensIn: 200_000,
    });
    expect(cost.plans).toEqual([
      {
        account: "claude-code",
        name: "Claude",
        calls: 1,
        reported: false,
        windows: [],
      },
      {
        account: "codex",
        name: "Codex",
        calls: 2,
        reported: true,
        windows: [
          {
            kind: "weekly",
            usedPercent: 5,
            basis: "measured",
            sharedCalls: 0,
            fromPercent: 10,
            accountPercent: 5,
            rolledOver: false,
            nowPercent: 15,
            resetsAt: "2026-10-01T00:00:00.000Z",
          },
        ],
      },
    ]);
    expect(cost.catalogueDate).toBe("2026-09-26");
    expect(cost.waits).toEqual([]);
  });

  it("answers an empty tab for a project that made no calls", () => {
    const db = database();
    const cost = runCostOf(db, "p1");
    expect(cost).toMatchObject({ calls: 0, cost: 0, apiEquivalent: null, byModel: [], plans: [] });
  });
});

describe("a run beside another project's call on the same plan", () => {
  it("says its share is shared with other use instead of charging the other call's use", () => {
    const db = database();
    db.exec("INSERT INTO projects VALUES ('p2','Other','16:9','{}','2026-09-27','2026-09-27')");
    // Another project's Codex image, of no reported tokens, drawn while p1's call ran.
    db.exec(
      `INSERT INTO provider_usage (id, project_id, stage, kind, provider, model, images, wall_ms, on_plan, created_at)
       VALUES ('img','p2','images','image','codex-image','gpt-image',1,20000,1,'2026-09-27T10:00:45.000Z')`,
    );
    createUsageMeter({
      db,
      ids: ulidIds,
      clock: fixedClock("2026-09-27T10:01:00.000Z"),
      catalogue: () => catalogue,
    }).record({
      projectId: "p1",
      stage: "article",
      kind: "llm",
      provider: "codex",
      model: "gpt-5.6-sol",
      tokensIn: 1000,
      tokensOut: 100,
      wallMs: 60_000,
      limits: {
        before: [{ kind: "weekly", usedPercent: 10, resetsAt: "2026-10-01T00:00:00.000Z" }],
        after: [{ kind: "weekly", usedPercent: 14, resetsAt: "2026-10-01T00:00:00.000Z" }],
      },
    });
    const [codex] = runCostOf(db, "p1").plans;
    expect(codex?.windows[0]).toMatchObject({
      usedPercent: null,
      basis: "shared",
      sharedCalls: 1,
      fromPercent: 10,
      accountPercent: 4,
      nowPercent: 14,
    });
  });
});

describe("other calls long before and after a project's own", () => {
  const week = (usedPercent: number) => [
    { kind: "weekly", usedPercent, resetsAt: "2026-10-01T00:00:00.000Z" },
  ];
  function calls(db: ReturnType<typeof database>) {
    db.exec("INSERT INTO projects VALUES ('p2','Other','16:9','{}','2026-09-27','2026-09-27')");
    const use = db.prepare(
      `INSERT INTO provider_usage (id, project_id, stage, kind, provider, model, tokens_in, wall_ms, on_plan, created_at)
       VALUES (?,?,'article','llm','claude-code','sonnet',1000,?,1,?)`,
    );
    const read = db.prepare(
      "INSERT INTO plan_limit_readings (id, project_id, account, reading_json, created_at) VALUES (?,?,'claude-code',?,?)",
    );
    return (id: string, project: string, wallMs: number, ended: string, percent: number) => {
      use.run(id, project, wallMs, ended);
      read.run(id, project, JSON.stringify({ after: week(percent), usageId: id }), ended);
    };
  }

  it("takes the reading just before a call and ignores the ones outside its gap", () => {
    const db = database();
    const call = calls(db);
    call("old", "p2", 1000, "2026-09-27T09:00:00.000Z", 5);
    call("just", "p2", 1000, "2026-09-27T09:55:00.000Z", 20);
    call("own", "p1", 60_000, "2026-09-27T10:01:00.000Z", 23);
    call("later", "p2", 1000, "2026-09-27T18:00:00.000Z", 60);
    expect(runCostOf(db, "p1").plans[0]?.windows[0]).toMatchObject({
      usedPercent: 3,
      basis: "measured",
      fromPercent: 20,
      nowPercent: 23,
    });
  });

  it("splits with a call that began during it and ended hours after", () => {
    const db = database();
    const call = calls(db);
    call("just", "p2", 1000, "2026-09-27T09:55:00.000Z", 20);
    call("own", "p1", 60_000, "2026-09-27T10:01:00.000Z", 24);
    call("long", "p2", 4 * 60 * 60_000, "2026-09-27T14:00:30.000Z", 60);
    expect(runCostOf(db, "p1").plans[0]?.windows[0]).toMatchObject({
      usedPercent: 2,
      basis: "split",
    });
  });
});

describe("a project saved before each call's own readings were kept", () => {
  it("shows the account's rise while it ran, never above 100%, marked approximate", () => {
    const db = database();
    db.exec(
      `INSERT INTO provider_usage (id, project_id, stage, kind, provider, model, wall_ms, on_plan, created_at)
       VALUES ('c1','p1','article','llm','claude-code','sonnet',60000,1,'2026-09-27T10:01:00.000Z')`,
    );
    // Parallel calls' readings zig-zag and the stated reset drifts by 6-10 minutes; the old
    // sum read this as 119% of the week.
    const readings = [
      [40, "2026-10-01T00:00:00.000Z"],
      [70, "2026-10-01T00:08:00.000Z"],
      [45, "2026-10-01T00:00:00.000Z"],
      [80, "2026-10-01T00:10:00.000Z"],
      [50, "2026-10-01T00:02:00.000Z"],
      [85, "2026-10-01T00:12:00.000Z"],
    ] as const;
    const insert = db.prepare(
      "INSERT INTO plan_limit_readings (id, project_id, account, reading_json, created_at) VALUES (?, 'p1', 'claude-code', ?, ?)",
    );
    for (const [index, [used, resetsAt]] of readings.entries())
      insert.run(
        `r${index}`,
        JSON.stringify({ after: [{ kind: "weekly", usedPercent: used, resetsAt }] }),
        `2026-09-27T10:0${index}:30.000Z`,
      );
    const [claude] = runCostOf(db, "p1").plans;
    expect(claude?.windows).toEqual([
      {
        kind: "weekly",
        usedPercent: 45,
        basis: "approximate",
        sharedCalls: 0,
        fromPercent: 40,
        accountPercent: 45,
        rolledOver: false,
        nowPercent: 85,
        resetsAt: "2026-10-01T00:12:00.000Z",
      },
    ]);
  });
});
