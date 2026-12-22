import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fixedClock } from "./kernel/clock.fake.js";
import type { Config } from "./kernel/config/index.js";
import { openDb } from "./kernel/db/index.js";
import { migrate } from "./kernel/db/migrate.js";
import { layout } from "./kernel/paths.js";
import { readVersion } from "./kernel/version.js";
import { boot, createScheduleTickLifecycle, markInterruptedStages, urlOf } from "./main.js";

const clock = fixedClock("2026-09-02T10:00:00.000Z");

function migrated(): DatabaseSync {
  const db = openDb(":memory:");
  migrate(db, clock);
  return db;
}

function addStage(db: DatabaseSync, id: string, state: string): void {
  db.prepare(
    "INSERT INTO stages (id, project_id, kind, source, state) VALUES (?, 'p1', ?, 'generate', ?)",
  ).run(id, id, state);
}

function dataDir(): string {
  return mkdtempSync(join(tmpdir(), "slopify-boot-"));
}

describe("markInterruptedStages", () => {
  it("fails every running stage and leaves the rest alone", () => {
    const db = migrated();
    db.exec("INSERT INTO projects VALUES ('p1','t','16:9','{}','2026-09-01','2026-09-01')");
    addStage(db, "research", "running");
    addStage(db, "article", "running");
    addStage(db, "audio", "pending");
    addStage(db, "images", "done");
    addStage(db, "video", "canceled");

    expect(markInterruptedStages(db, clock)).toBe(2);

    expect(db.prepare("SELECT id, state, failure_reason, finished_at FROM stages").all()).toEqual([
      {
        id: "research",
        state: "failed",
        failure_reason: "interrupted",
        finished_at: "2026-09-02T10:00:00.000Z",
      },
      {
        id: "article",
        state: "failed",
        failure_reason: "interrupted",
        finished_at: "2026-09-02T10:00:00.000Z",
      },
      { id: "audio", state: "pending", failure_reason: null, finished_at: null },
      { id: "images", state: "done", failure_reason: null, finished_at: null },
      { id: "video", state: "canceled", failure_reason: null, finished_at: null },
    ]);
  });

  it("returns interrupted paused work to pending and keeps the pause after reopening", () => {
    const db = migrated();
    db.exec("INSERT INTO projects VALUES ('p1','t','16:9','{}','2026-09-01','2026-09-01')");
    db.exec("INSERT INTO project_controls (project_id, paused) VALUES ('p1', 1)");
    addStage(db, "research", "running");
    expect(markInterruptedStages(db, clock)).toBe(1);
    expect(db.prepare("SELECT state, failure_reason, finished_at FROM stages").get()).toEqual({
      state: "pending",
      failure_reason: null,
      finished_at: null,
    });
    expect(db.prepare("SELECT paused FROM project_controls").get()).toEqual({ paused: 1 });
  });

  it("changes nothing when no stage was running", () => {
    expect(markInterruptedStages(migrated(), clock)).toBe(0);
  });
});

describe("schedule tick lifecycle", () => {
  it("holds the updater mutation lease for the full tick and drains it before stop resolves", async () => {
    const events: string[] = [];
    let finish = () => {};
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const ticks = createScheduleTickLifecycle({
      beginMutation: () => {
        events.push("lease");
        return () => {
          events.push("release");
        };
      },
      tick: async () => {
        events.push("tick");
        await pending;
        events.push("done");
      },
      report: () => {
        throw new Error("Unexpected schedule failure");
      },
    });

    const running = ticks.tick();
    const duplicate = ticks.tick();
    expect(events).toEqual(["lease", "tick"]);
    let stopped = false;
    const stopping = ticks.stop().then(() => {
      stopped = true;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);

    finish();
    await Promise.all([running, duplicate, stopping]);
    expect(events).toEqual(["lease", "tick", "done", "release"]);
    expect(stopped).toBe(true);
  });

  it("does not start a tick while updates are locked or after stopping begins", async () => {
    const tick = vi.fn(async () => undefined);
    const ticks = createScheduleTickLifecycle({
      beginMutation: () => undefined,
      tick,
      report: () => undefined,
    });

    await ticks.tick();
    await ticks.stop();
    await ticks.tick();

    expect(tick).not.toHaveBeenCalled();
  });
});

// Each case boots the whole app, and some boot it twice; on a shared Windows runner a single
// boot can take several seconds.
describe("boot", { timeout: 30_000 }, () => {
  const running: Array<() => Promise<void>> = [];

  afterEach(async () => {
    vi.unstubAllEnvs();
    for (const stop of running.splice(0)) {
      await stop();
    }
  });

  function config(dir: string, port = 0): Config {
    return { port, host: "127.0.0.1", dataDir: dir, open: false };
  }

  it("rejects a missing ffmpeg override before serving jobs and releases the lock", async () => {
    const dir = dataDir();
    vi.stubEnv("SLOPIFY_FFMPEG", join(dir, "missing", "ffmpeg.exe"));
    await expect(boot(config(dir))).rejects.toThrow(/SLOPIFY_FFMPEG/);
    expect(existsSync(join(dir, "slopify.db"))).toBe(false);
    vi.unstubAllEnvs();
    await (await boot(config(dir))).stop();
  });

  it("creates the tree, migrates, and logs", async () => {
    const dir = dataDir();

    const { paths, stop } = await boot(config(dir));
    running.push(stop);

    expect(existsSync(paths.db)).toBe(true);
    expect(existsSync(paths.projects)).toBe(true);
    expect(existsSync(paths.staging)).toBe(true);
    const db = openDb(paths.db);
    expect(db.prepare("SELECT version FROM schema_migrations").all()).toEqual([
      { version: 1 },
      { version: 2 },
      { version: 3 },
      { version: 4 },
      { version: 5 },
      { version: 6 },
      { version: 7 },
      { version: 8 },
      { version: 9 },
      { version: 10 },
      { version: 11 },
      { version: 12 },
      { version: 13 },
      { version: 14 },
      { version: 15 },
      { version: 16 },
      { version: 17 },
      { version: 18 },
      { version: 19 },
      { version: 22 },
      { version: 24 },
      { version: 25 },
      { version: 26 },
      { version: 27 },
      { version: 30 },
      { version: 31 },
      { version: 32 },
      { version: 34 },
      { version: 35 },
      { version: 37 },
      { version: 38 },
      { version: 39 },
      { version: 40 },
      { version: 41 },
      { version: 42 },
      { version: 43 },
      { version: 44 },
      { version: 45 },
      { version: 46 },
      { version: 47 },
      { version: 48 },
      { version: 49 },
      { version: 50 },
      { version: 51 },
      { version: 52 },
      { version: 53 },
      { version: 54 },
      { version: 55 },
      { version: 56 },
      { version: 57 },
      { version: 58 },
      { version: 59 },
      { version: 60 },
      { version: 61 },
      { version: 62 },
      { version: 63 },
      { version: 64 },
      { version: 65 },
      { version: 66 },
      { version: 67 },
      { version: 68 },
      { version: 70 },
      { version: 71 },
      { version: 72 },
      { version: 73 },
      { version: 74 },
      { version: 75 },
      { version: 76 },
      { version: 77 },
      { version: 78 },
      { version: 79 },
      { version: 80 },
      { version: 81 },
    ]);
    db.close();
  });

  it("leaves project files untouched until a provisional update is committed", async () => {
    const dir = dataDir();
    // A deleted project's folder (named by its id), which cleanup removes once committed.
    const orphan = join(dir, "projects", "01JZZZZZZZZZZZZZZZZZZZZZZZ", "media.wav");
    mkdirSync(join(dir, "projects", "01JZZZZZZZZZZZZZZZZZZZZZZZ"), { recursive: true });
    writeFileSync(orphan, "must survive a failed candidate");
    vi.stubEnv("SLOPIFY_UPDATE_TOKEN", "a".repeat(64));
    vi.stubEnv("SLOPIFY_UPDATE_PENDING", "1");

    const candidate = await boot(config(dir));
    expect(existsSync(orphan)).toBe(true);
    mkdirSync(join(dir, "updates"), { recursive: true });
    writeFileSync(
      join(dir, "updates", "current.json"),
      JSON.stringify({ version: readVersion(), token: "a".repeat(64) }),
    );
    expect(
      (
        await fetch(`${candidate.url}/api/update/activate`, {
          method: "POST",
          headers: { "X-Slopify-Update-Token": "a".repeat(64) },
        })
      ).status,
    ).toBe(200);
    await vi.waitFor(() => expect(existsSync(orphan)).toBe(false));
    running.push(candidate.stop);
  });

  it("serves the HTTP app at the URL it returns and stops it again", async () => {
    const { url, stop } = await boot(config(dataDir()));

    const health = await fetch(`${url}/api/health`);
    expect(health.status).toBe(200);
    expect(health.headers.get("x-slopify-version")).toBe(readVersion());
    const drafts = await fetch(`${url}/api/drafts`);
    expect(drafts.status).toBe(200);
    expect(await drafts.json()).toEqual({ drafts: [] });
    await stop();

    await expect(fetch(`${url}/api/health`)).rejects.toThrow();
  });

  it("refuses in-app package updates in a container", async () => {
    vi.stubEnv("SLOPIFY_DISABLE_UPDATES", "1");
    const { url, stop } = await boot(config(dataDir()));
    running.push(stop);

    const response = await fetch(`${url}/api/update`, { method: "POST" });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("npx @gentbajko/slopify@latest update");
  });

  it("releases the lock when the port is already taken", async () => {
    const dir = dataDir();
    const taken = await boot(config(dataDir()));
    running.push(taken.stop);
    const port = Number(new URL(taken.url).port);

    await expect(boot(config(dir, port))).rejects.toThrow();

    const second = await boot(config(dir));
    running.push(second.stop);
    expect(second.url).not.toBe("");
  });

  it("refuses a second instance on the same data directory", async () => {
    const dir = dataDir();
    const { stop } = await boot(config(dir));
    running.push(stop);

    await expect(boot(config(dir))).rejects.toThrow(/already running on this data directory/);
  });

  // A paused project whose one image review waits for an agent, due `deadline`.
  function seedWaitingReview(db: DatabaseSync, id: string, deadline: string): void {
    if (db.prepare("SELECT 1 FROM projects WHERE id='p1'").get() === undefined)
      db.exec(`INSERT INTO projects VALUES ('p1','t','16:9','{}','2026-09-01','2026-09-01');
        INSERT INTO project_controls (project_id, paused) VALUES ('p1', 1);
        INSERT INTO project_revisions (id,project_id,config,content,fingerprints,created_at)
          VALUES ('r1','p1','{}','{}','{}','2026-09-01');
        INSERT INTO project_heads VALUES ('p1','r1');
        INSERT INTO stages (id,project_id,kind,source,state) VALUES ('s1','p1','images','generate','pending');`);
    db.prepare(
      `INSERT INTO revision_work (id,project_id,revision_id,stage_id,kind,fingerprint,state,dispatch_state,created_at)
       VALUES (?,'p1','r1','s1','images','f','pending','held','2026-09-01')`,
    ).run(`w-${id}`);
    db.prepare(
      "INSERT INTO revision_work_reservations (project_id,revision_id,work_key,work_id,fingerprint) VALUES ('p1','r1',?,?,?)",
    ).run(`review:${id}`, `w-${id}`, `rf-${id}`);
    db.prepare(
      `INSERT INTO external_reviews (id,project_id,revision_id,work_id,piece_id,work_key,item_key,stage,item_fingerprint,review_fingerprint,material,state,waiting_since,deadline_at)
       VALUES (?,'p1','r1',?,'piece',?,?,'images','if',?,?,'waiting','2026-09-01',?)`,
    ).run(id, `w-${id}`, `review:${id}`, `image:${id}`, `rf-${id}`, material, deadline);
  }

  const material = JSON.stringify({
    request: { stage: "images", instruction: "", sections: [], images: [] },
    images: [],
  });

  function reviewState(db: DatabaseSync, id: string): unknown {
    return db.prepare("SELECT state FROM external_reviews WHERE id=?").get(id);
  }

  it("passes a review left overdue by a restart at boot, and one falling due every five seconds", async () => {
    const dir = dataDir();
    const seed = openDb(layout(dir).db);
    migrate(seed, clock);
    seedWaitingReview(seed, "overdue", "2026-09-01T00:00:00.000Z");
    seed.close();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const { paths, stop } = await boot(config(dir));
      running.push(stop);
      const db = openDb(paths.db);
      expect(reviewState(db, "overdue")).toEqual({ state: "auto-passed" });
      seedWaitingReview(db, "later", "2026-09-01T00:00:00.000Z");
      vi.advanceTimersByTime(4_999);
      expect(reviewState(db, "later")).toEqual({ state: "waiting" });
      vi.advanceTimersByTime(1);
      expect(reviewState(db, "later")).toEqual({ state: "auto-passed" });
      db.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets the data directory be booted again after stop", async () => {
    const dir = dataDir();

    await (await boot(config(dir))).stop();
    const { paths, stop } = await boot(config(dir));
    running.push(stop);

    expect(existsSync(paths.lock)).toBe(true);
  });
});

describe("urlOf", () => {
  it("brackets an IPv6 literal and leaves a name or IPv4 host alone", () => {
    expect(urlOf("127.0.0.1", 6969)).toBe("http://127.0.0.1:6969");
    expect(urlOf("::1", 6969)).toBe("http://[::1]:6969");
  });
});
