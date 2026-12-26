import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { fixedClock } from "../../kernel/clock.fake.js";
import { openDb } from "../../kernel/db/index.js";
import { migrate } from "../../kernel/db/migrate.js";
import type { Ids } from "../../kernel/ids.js";
import type { Log } from "../../kernel/log.js";
import { ensureDirs, layout } from "../../kernel/paths.js";
import type {
  ProjectListing,
  ProjectSummary,
  RunDraft,
  Stage,
} from "../../slices/admission/model.js";
import { projectStateWord, queuedRun, waitsForPerson } from "../../slices/admission/state-words.js";
import { defaultChannelId } from "../../slices/channels/model.js";
import { createCastMember } from "../../slices/channels/service.js";
import { writeSampleRecord } from "../../slices/onboarding/state.js";
import { defaultVoicesSettings } from "../../slices/voices/model.js";
import { createHub } from "../events/hub.js";
import { createApp } from "./app.js";

const clock = fixedClock("2026-09-02T10:00:00.000Z");
const log: Log = { write: (): void => {} };

interface Harness {
  readonly app: ReturnType<typeof createApp>;
  readonly db: DatabaseSync;
  readonly ticked: string[];
}

function harness(): Harness {
  const paths = layout(mkdtempSync(join(tmpdir(), "slopify-projects-")));
  ensureDirs(paths, { mode: 0o700 });
  const db = openDb(paths.db);
  migrate(db, clock);
  let n = 0;
  const ids: Ids = {
    next: (): string => {
      n += 1;
      return `id${n}`;
    },
  };
  const ticked: string[] = [];
  const app = createApp({
    db,
    paths,
    hub: createHub({ ids, log }),
    runner: {
      // The real runner claims every eligible stage inside tick, before the response is
      // written; this fake does the one claim the skeleton run makes.
      tick: (projectId: string): void => {
        ticked.push(projectId);
        db.prepare(
          "UPDATE stages SET state = 'running' WHERE project_id = ? AND kind = 'video' AND state = 'pending'",
        ).run(projectId);
      },
      settled: async (): Promise<void> => {},
      abortProject: async (): Promise<void> => {},
      abortAll: async (): Promise<void> => {},
    },
    clock,
    ids,
    log,
    version: "1.2.3",
    webDist: join(paths.dataDir, "missing"),
    flushSoon: (): void => {},
    // These routes never probe; the CLI status routes carry their own harness.
    probe: () => Promise.resolve({ ran: false, stdout: "" }),
  });
  return { app, db, ticked };
}

async function stage(app: Harness["app"], kind: string, body: string): Promise<string> {
  const form = new FormData();
  form.set("file", new File([body], `${kind}.bin`));
  const response = await app.request(`/api/staging/${kind}`, {
    method: "POST",
    headers: { "x-slopify-client": "test" },
    body: form,
  });
  return ((await response.json()) as { id: string }).id;
}

function draft(over: Partial<RunDraft> = {}): RunDraft {
  return {
    title: "Rope Tricks",
    format: "16:9",
    sources: {
      research: "off",
      article: "provide",
      audio: "provide",
      images: "provide",
      thumbnail: "off",
      video: "generate",
    },
    imagePrompts: [],
    values: {},
    provided: { article: "The article." },
    silenceGapSeconds: 3,
    imageSeconds: 15,
    zoomPercent: 22.5,
    motionStyle: "zoom",
    edgeSilenceSeconds: 0,
    ...over,
  };
}

async function post(app: Harness["app"], body: unknown): Promise<Response> {
  return await app.request("/api/projects", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "x-slopify-client": "test", "content-type": "application/json" },
  });
}

describe("optional run outputs", () => {
  it("creates an Article-only project without uploads or hidden entry requirements", async () => {
    const { app, db } = harness();
    const response = await post(
      app,
      draft({
        sources: {
          research: "off",
          article: "provide",
          audio: "off",
          images: "off",
          thumbnail: "off",
          video: "off",
        },
        intro: { name: "Deleted intro", mode: "llm" },
        outro: { name: "Deleted outro", mode: "llm" },
        imagePrompts: [{ name: "Deleted image", number: 1 }],
      }),
    );
    expect(response.status).toBe(201);
    const created = (await response.json()) as {
      project: ProjectSummary;
      stages: readonly Stage[];
    };
    expect(created.project.status).toBe("done");
    expect(created.project.config.intro).toBeUndefined();
    expect(created.stages.filter((stage) => stage.state === "skipped")).toHaveLength(6);
    db.close();
  });

  it("normalizes a run without images into a queued WAV export", async () => {
    const { app, db } = harness();
    const audio = await stage(app, "audio", "supplied narration");
    const response = await post(
      app,
      draft({
        sources: { ...draft().sources, images: "off" },
        provided: { article: "An article", audio },
      }),
    );
    expect(response.status).toBe(201);
    const created = (await response.json()) as {
      project: ProjectSummary;
      stages: readonly Stage[];
    };
    expect(created.project.config.sources.video).toBe("off");
    expect(created.stages.find((stage) => stage.kind === "video")).toMatchObject({
      state: "running",
      source: "off",
    });
    db.close();
  });

  it("accepts a silent slideshow with provided images and no voice", async () => {
    const { app, db } = harness();
    const image = await stage(app, "images", "supplied image");
    const response = await post(
      app,
      draft({
        sources: { ...draft().sources, audio: "off" },
        provided: { article: "An article", images: [image] },
      }),
    );
    expect(response.status).toBe(201);
    const created = (await response.json()) as {
      project: ProjectSummary;
      stages: readonly Stage[];
    };
    expect(created.project.config.sources.video).toBe("generate");
    expect(created.stages.find((stage) => stage.kind === "audio")?.state).toBe("skipped");
    db.close();
  });
});

describe("POST /api/projects", () => {
  it("creates the project and hands it to the runner", async () => {
    const { app, ticked } = harness();
    const audio = await stage(app, "audio", "narration");
    const image = await stage(app, "images", "a picture");

    const response = await post(
      app,
      draft({ provided: { article: "The article.", audio, images: [image] } }),
    );

    expect(response.status).toBe(201);
    const created = (await response.json()) as {
      project: { id: string; status: string; title: string };
      stages: Array<{ kind: string; state: string }>;
    };
    expect(created.project.title).toBe("Rope Tricks");
    // The status and the stages are read from the same moment: the runner has already
    // claimed the video stage by the time the 201 is written.
    expect(created.project.status).toBe("running");
    expect(created.stages.map((row) => `${row.kind}:${row.state}`)).toEqual([
      "research:skipped",
      "article:provided",
      "audio:provided",
      "images:provided",
      "thumbnail:skipped",
      "video:running",
      "document:skipped",
    ]);
    expect(ticked).toEqual([created.project.id]);
  });

  it("marks the failing fields rather than creating anything", async () => {
    const { app, db, ticked } = harness();

    const response = await post(app, draft({ title: "  " }));

    expect(response.status).toBe(400);
    expect(response.headers.get("content-type")).toBe("application/problem+json");
    expect(await response.json()).toMatchObject({
      status: 400,
      fields: [
        { field: "title", message: "Enter a title for this video." },
        { field: "provided.audio", message: "Pick an audio file." },
        { field: "provided.images", message: "Pick at least one image." },
      ],
    });
    expect(db.prepare("SELECT count(*) AS n FROM projects").get()).toEqual({ n: 0 });
    expect(ticked).toEqual([]);
  });

  it("refuses a body that is not a run configuration at all", async () => {
    const { app } = harness();

    const response = await post(app, { title: "Rope Tricks" });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ detail: /does not match this endpoint/ });
  });
});

// Substitution through the route: the picked prompts decide which fields a run requires,
// and their bodies are what the project stores rendered.
describe("POST /api/projects with library templates", () => {
  async function savePrompt(app: Harness["app"], body: unknown): Promise<void> {
    await app.request("/api/prompts", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "x-slopify-client": "test", "content-type": "application/json" },
    });
  }

  async function saveEntry(app: Harness["app"], body: unknown): Promise<void> {
    await app.request("/api/entries", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "x-slopify-client": "test", "content-type": "application/json" },
    });
  }

  async function generating(app: Harness["app"], over: Partial<RunDraft> = {}): Promise<RunDraft> {
    const audio = await stage(app, "audio", "narration");
    return draft({
      sources: {
        research: "off",
        article: "generate",
        audio: "provide",
        images: "generate",
        thumbnail: "off",
        video: "generate",
      },
      llm: { provider: "openrouter", model: "m" },
      images: { provider: "fal", model: "m" },
      provided: { audio },
      articlePrompt: "Dossier",
      imagePrompts: [{ name: "Oils", number: 1 }],
      ...over,
    });
  }

  it("renders the picked bodies and stores them on the project", async () => {
    const { app, db } = harness();
    await savePrompt(app, {
      kind: "article",
      name: "Dossier",
      body: "Compose a dossier on {{topic}}.",
    });
    await savePrompt(app, { kind: "image", name: "Oils", body: "An oil painting of {{topic}}." });

    const response = await post(
      app,
      await generating(app, { values: { topic: "  rope tricks  " } }),
    );

    expect(response.status).toBe(201);
    const created = (await response.json()) as { project: { id: string } };
    const row = db.prepare("SELECT config FROM projects WHERE id = ?").get(created.project.id) as {
      config: string;
    };
    // The values are stored trimmed and the same name fills both bodies.
    expect(JSON.parse(row.config)).toMatchObject({
      values: { topic: "rope tricks" },
      rendered: {
        article: "Compose a dossier on rope tricks.",
        "imagePrompts.0": "An oil painting of rope tricks.",
      },
    });
  });

  it("requires a value for every slot the picked bodies ask for", async () => {
    const { app, db } = harness();
    await savePrompt(app, { kind: "article", name: "Dossier", body: "{{topic}} in {{tone}}" });
    await savePrompt(app, { kind: "image", name: "Oils", body: "{{era}}" });

    const response = await post(app, await generating(app, { values: { topic: "rope" } }));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      fields: [
        { field: "values.tone", message: "Fill in this field." },
        { field: "values.era", message: "Fill in this field." },
      ],
    });
    expect(db.prepare("SELECT count(*) AS n FROM projects").get()).toEqual({ n: 0 });
  });

  // A template deleted between selection and Play.
  it("marks a picked prompt the library no longer holds", async () => {
    const { app } = harness();
    await savePrompt(app, { kind: "article", name: "Dossier", body: "b" });

    const response = await post(
      app,
      await generating(app, { imagePrompts: [{ name: "Gone", number: 1 }] }),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      fields: [
        {
          field: "imagePrompts.0.name",
          message: "That image prompt was deleted. Choose another.",
        },
      ],
    });
  });

  // The LLM row follows the saved entry's mode, not the request's claim.
  it("takes a picked entry's mode from the library", async () => {
    const { app } = harness();
    await savePrompt(app, { kind: "article", name: "Dossier", body: "b" });
    await savePrompt(app, { kind: "image", name: "Oils", body: "b" });
    await saveEntry(app, {
      category: "intro",
      mode: "llm",
      name: "Welcome",
      body: "Greet them.",
    });

    const response = await post(
      app,
      await generating(app, {
        sources: {
          research: "off",
          article: "provide",
          audio: "generate",
          images: "generate",
          thumbnail: "off",
          video: "generate",
        },
        provided: { article: "The article." },
        audio: { provider: "elevenlabs", model: "eleven_multilingual_v2", voice: "v1" },
        llm: undefined,
        intro: { name: "Welcome", mode: "text" },
      }),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      fields: [{ field: "llm", message: "Choose a Service and a Model under Written by." }],
    });
  });

  // A slot name is whatever the user typed, so a prompt may name a member of Object's
  // prototype. Neither the required-value check nor the render may answer from it: the first
  // would let an unfilled field through, the second would splice a function's source into a
  // prompt bound for a provider.
  it("treats {{constructor}} as an ordinary slot", async () => {
    const { app, db } = harness();
    await savePrompt(app, { kind: "article", name: "Dossier", body: "Write {{constructor}} now." });
    await savePrompt(app, { kind: "image", name: "Oils", body: "A {{constructor}}." });

    const unfilled = await post(app, await generating(app));

    expect(unfilled.status).toBe(400);
    expect(await unfilled.json()).toMatchObject({
      fields: [{ field: "values.constructor", message: "Fill in this field." }],
    });

    const filled = await post(app, await generating(app, { values: { constructor: "a rope" } }));

    expect(filled.status).toBe(201);
    const created = (await filled.json()) as { project: { id: string } };
    const row = db.prepare("SELECT config FROM projects WHERE id = ?").get(created.project.id) as {
      config: string;
    };
    expect(JSON.parse(row.config)).toMatchObject({
      rendered: { article: "Write a rope now.", "imagePrompts.0": "A a rope." },
    });
  });
});

describe("POST /api/projects/move-channel", () => {
  it("moves the projects to the channel, and refuses a channel that doesn't exist", async () => {
    const { app, db } = harness();
    const config = (title: string) =>
      `'{"title":"${title}","format":"16:9","sources":{"research":"off","article":"provide","audio":"provide","images":"provide","thumbnail":"off","video":"generate"},"imagePrompts":[],"values":{},"provided":{},"silenceGapSeconds":3,"rendered":{}}'`;
    db.exec(
      `INSERT INTO projects VALUES ('p1','ground.one','16:9',${config("ground.one")},'2026-09-01','2026-09-01')`,
    );
    db.exec(
      `INSERT INTO projects VALUES ('p2','A video','16:9',${config("A video")},'2026-09-02','2026-09-02')`,
    );
    db.exec(
      "INSERT INTO channels (id,name,is_default,created_at,updated_at) VALUES ('assets','Assets',0,'x','x')",
    );
    const move = (body: unknown) =>
      app.request("/api/projects/move-channel", {
        method: "POST",
        headers: { "x-slopify-client": "test", "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const moved = await move({ projectIds: ["p1", "gone"], channelId: "assets" });
    expect(await moved.json()).toEqual({ moved: 1, channelId: "assets" });
    const listed = (await (await app.request("/api/projects")).json()) as {
      projects: { id: string; channelId: string }[];
    };
    expect(listed.projects.find((one) => one.id === "p1")?.channelId).toBe("assets");
    expect(listed.projects.find((one) => one.id === "p2")?.channelId).toBe(defaultChannelId);
    expect((await move({ projectIds: ["p2"], channelId: "nowhere" })).status).toBe(404);
  });
});

describe("GET /api/projects", () => {
  it("lists what has been created, newest first, with the derived status", async () => {
    const { app, db } = harness();
    db.exec(
      'INSERT INTO projects VALUES (\'p1\',\'First\',\'16:9\',\'{"title":"First","format":"16:9","sources":{"research":"off","article":"provide","audio":"provide","images":"provide","thumbnail":"off","video":"generate"},"imagePrompts":[],"values":{},"provided":{},"silenceGapSeconds":3,"rendered":{}}\',\'2026-09-01\',\'2026-09-01\')',
    );
    db.exec(
      'INSERT INTO projects VALUES (\'p2\',\'Second\',\'9:16\',\'{"title":"Second","format":"9:16","sources":{"research":"off","article":"provide","audio":"provide","images":"provide","thumbnail":"off","video":"generate"},"imagePrompts":[],"values":{},"provided":{},"silenceGapSeconds":3,"rendered":{}}\',\'2026-09-02\',\'2026-09-02\')',
    );
    db.exec(
      "INSERT INTO stages (id, project_id, kind, source, state) VALUES ('s1','p1','video','generate','failed')",
    );

    const response = await app.request("/api/projects");

    expect(response.status).toBe(200);
    expect((await response.json()) as { projects: Array<{ id: string; status: string }> }).toEqual({
      projects: [
        expect.objectContaining({ id: "p2", status: "pending" }),
        expect.objectContaining({ id: "p1", status: "failed" }),
      ],
    });
  });

  it("lists nothing before anything is created", async () => {
    const { app } = harness();
    expect(await (await app.request("/api/projects")).json()).toEqual({ projects: [] });
  });

  // With Article off a run still makes a blank one for its other steps to read. Nobody asked for
  // it, so the page and the list say the article is off and never offer the blank files.
  it("reads a switched-off article as off once its blank files are made", async () => {
    const { app, db } = harness();
    db.exec(
      'INSERT INTO projects VALUES (\'p1\',\'Lamp\',\'1:1\',\'{"title":"Lamp","format":"1:1","sources":{"research":"off","article":"off","audio":"off","images":"generate","thumbnail":"off","video":"off"},"imagePrompts":[],"values":{},"provided":{},"silenceGapSeconds":3,"rendered":{}}\',\'2026-09-01\',\'2026-09-01\')',
    );
    db.exec(
      "INSERT INTO stages (id, project_id, kind, source, state) VALUES ('s1','p1','article','off','done'),('s2','p1','images','generate','failed')",
    );
    db.exec(
      "INSERT INTO outputs(id,project_id,stage_kind,role,path,bytes,meta,created_at) VALUES ('o1','p1','article','article_md','article.md',0,'{}','today'),('o2','p1','article','article_txt','article.txt',0,'{}','today'),('o3','p1','images','image','1.png',9,'{}','today')",
    );

    const page = (await (await app.request("/api/projects/p1")).json()) as {
      project: { status: string };
      stages: readonly Stage[];
      outputs: readonly { id: string }[];
    };
    expect(page.stages.map((stage) => [stage.kind, stage.state])).toEqual([
      ["article", "skipped"],
      ["images", "failed"],
    ]);
    expect(page.outputs.map((output) => output.id)).toEqual(["o3"]);
    // The blank article is not something the run made, so its images failing is a failed run.
    expect(page.project.status).toBe("failed");
    const list = (await (await app.request("/api/projects")).json()) as {
      projects: { status: string; progress: number }[];
    };
    expect(list.projects[0]).toMatchObject({ status: "failed", progress: 0 });
  });

  // Running rows carry the thin meter under the row averaging stage progress. The share is
  // computed here, from the stage rows the list already reads to derive the status, so a row
  // costs one number rather than six stage rows.
  it("carries a progress share per row, averaged over the stages the run asked for", async () => {
    const { app, db } = harness();
    db.exec(
      'INSERT INTO projects VALUES (\'p1\',\'First\',\'16:9\',\'{"title":"First","format":"16:9","sources":{"research":"off","article":"provide","audio":"provide","images":"provide","thumbnail":"off","video":"generate"},"imagePrompts":[],"values":{},"provided":{},"silenceGapSeconds":3,"rendered":{}}\',\'2026-09-01\',\'2026-09-01\')',
    );
    db.exec(
      "INSERT INTO stages (id, project_id, kind, source, state, progress_current, progress_total) VALUES ('s1','p1','research','generate','done',NULL,NULL)",
    );
    db.exec(
      "INSERT INTO stages (id, project_id, kind, source, state, progress_current, progress_total) VALUES ('s2','p1','article','generate','running',1,4)",
    );
    db.exec(
      "INSERT INTO stages (id, project_id, kind, source, state) VALUES ('s3','p1','video','generate','pending')",
    );

    const response = await app.request("/api/projects");

    const body = (await response.json()) as {
      projects: Array<{ status: string; progress: number }>;
    };
    // done + a quarter + nothing, over three stages.
    expect(body.projects[0]?.status).toBe("running");
    expect(body.projects[0]?.progress).toBeCloseTo(1.25 / 3, 10);
  });

  // What a held run waits for is the server's one rule (`reviews/holds.ts`): the list and the
  // project's page carry it the same way.
  it("says a held run waits for its day only at its schedule's own video hold, and for an agent while its review waits", async () => {
    const { app, db } = harness();
    db.exec(
      'INSERT INTO projects VALUES (\'p1\',\'First\',\'16:9\',\'{"title":"First","format":"16:9","sources":{"research":"off","article":"provide","audio":"provide","images":"provide","thumbnail":"off","video":"generate"},"imagePrompts":[],"values":{},"provided":{},"silenceGapSeconds":3,"rendered":{}}\',\'2026-09-01\',\'2026-09-01\')',
    );
    db.exec("PRAGMA foreign_keys=OFF");
    db.exec("INSERT INTO project_heads VALUES ('p1','r1')");
    db.exec(
      "INSERT INTO stages (id, project_id, kind, source, state) VALUES ('s1','p1','article','provide','done'), ('s2','p1','images','provide','pending'), ('s3','p1','video','generate','pending')",
    );
    const gate = (stage: string) =>
      db
        .prepare(
          "INSERT INTO review_checkpoints (project_id,revision_id,checkpoint_id,stage,work_id,fingerprint,state,created_at) VALUES ('p1','r1',?,?,'w1',?,'held','2026-09-01')",
        )
        .run(`${stage}-gate`, stage, "a".repeat(64));
    gate("images");
    gate("video");
    db.exec(
      "INSERT INTO prepared_videos (project_id,schedule_id,title,added_checkpoint,prepared_at) VALUES ('p1','s1','First',1,'2026-09-01')",
    );
    // The video's step is admitted, waiting behind its hold.
    db.exec(
      "INSERT INTO revision_work(id,project_id,revision_id,stage_id,kind,fingerprint,state,dispatch_state,created_at) VALUES ('w-video','p1','r1','s3','video','v','pending','allowed','2026-09-01')",
    );
    db.exec(
      "INSERT INTO revision_work_reservations(project_id,revision_id,work_key,work_id,fingerprint) VALUES ('p1','r1','export:video','w-video','v')",
    );
    const read = async () => {
      const list = (await (await app.request("/api/projects")).json()) as {
        projects: (ProjectSummary & {
          holding?: readonly { checkpointId: string; waitsFor: string }[];
        })[];
      };
      const page = (await (await app.request("/api/projects/p1")).json()) as {
        project: ProjectSummary;
        resumable: boolean;
        holding: readonly { checkpointId: string; waitsFor: string }[];
      };
      // The list carries the same holds, so Home needs no project read per item.
      expect(list.projects[0]?.holding ?? []).toEqual(page.holding);
      const pick = (project: ProjectSummary | undefined) => ({
        prepared: project?.prepared,
        waitingForAgent: project?.waitingForAgent,
      });
      return {
        list: pick(list.projects[0]),
        page: pick(page.project),
        resumable: page.resumable,
        holding: page.holding.map((hold) => [hold.checkpointId, hold.waitsFor]),
      };
    };
    // Held at the template's images checkpoint first: that review is the person's. The video's
    // hold isn't reached until the images are made.
    const first = await read();
    expect(first.list).toEqual({ prepared: undefined, waitingForAgent: undefined });
    expect(first.holding).toEqual([["images-gate", "person"]]);
    db.exec("UPDATE review_checkpoints SET state='released', approved_at='x' WHERE stage='images'");
    db.exec("UPDATE stages SET state='done' WHERE kind='images'");
    // Only the schedule's own Before Video hold is left: it waits for its day.
    const prepared = await read();
    expect(prepared.list).toEqual({ prepared: true, waitingForAgent: undefined });
    expect(prepared.page).toEqual(prepared.list);
    expect(prepared.holding).toEqual([["video-gate", "day"]]);
    // Its images remade and parked on an agent's review: Continue the run would only park it.
    db.exec("UPDATE stages SET state='pending' WHERE kind='images'");
    db.exec(
      "INSERT INTO revision_work(id,project_id,revision_id,stage_id,kind,fingerprint,state,dispatch_state,created_at) VALUES ('w1','p1','r1','s2','images','f','pending','held','2026-09-01')",
    );
    db.exec(
      "INSERT INTO revision_work_reservations(project_id,revision_id,work_key,work_id,fingerprint) VALUES ('p1','r1','review:image:one','w1','review-fp')",
    );
    db.exec(
      `INSERT INTO external_reviews(id,project_id,revision_id,work_id,piece_id,work_key,item_key,stage,item_fingerprint,review_fingerprint,material,state,waiting_since,deadline_at)
       VALUES ('er1','p1','r1','w1','piece','review:image:one','image:one','images','item-fp','review-fp','{}','waiting','2026-09-01','2026-09-02')`,
    );
    const agent = await read();
    expect(agent.list.waitingForAgent).toBe(true);
    expect(agent.page.waitingForAgent).toBe(true);
    expect(agent.resumable).toBe(false);
    expect(agent.holding).toEqual([]);
  });

  // A run held at "Pause after the images (before the video)" with every step before it supplied
  // made nothing itself: it waits for the person all the same, never its turn in the queue.
  it("lists a run held at a checkpoint before it made anything as waiting for the person", async () => {
    const { app, db } = harness();
    db.exec(
      'INSERT INTO projects VALUES (\'p1\',\'First\',\'16:9\',\'{"title":"First","format":"16:9","sources":{"research":"off","article":"provide","audio":"off","images":"provide","thumbnail":"off","video":"generate"},"imagePrompts":[],"values":{},"provided":{},"silenceGapSeconds":3,"rendered":{}}\',\'2026-09-01\',\'2026-09-01\')',
    );
    db.exec("PRAGMA foreign_keys=OFF");
    db.exec("INSERT INTO project_heads VALUES ('p1','r1')");
    db.exec(
      "INSERT INTO stages (id, project_id, kind, source, state) VALUES ('s1','p1','article','provide','provided'), ('s2','p1','images','provide','provided'), ('s3','p1','video','generate','pending')",
    );
    db.prepare(
      "INSERT INTO review_checkpoints (project_id,revision_id,checkpoint_id,stage,work_id,fingerprint,state,created_at) VALUES ('p1','r1','video-gate','video','w1',?,'held','2026-09-01')",
    ).run("a".repeat(64));
    const listed = (
      (await (await app.request("/api/projects")).json()) as { projects: ProjectListing[] }
    ).projects[0];
    expect(listed).toMatchObject({ status: "pending", progress: 0 });
    expect(listed?.holding?.map((hold) => hold.waitsFor)).toEqual(["person"]);
    if (listed === undefined) throw new Error("no row");
    expect(projectStateWord(listed)).toBe("Waiting for your review");
    expect(waitsForPerson(listed)).toBe(true);
    expect(queuedRun(listed)).toBe(false);
  });

  // A step that failed on something time can fix waits to run again by itself: the list reads the
  // run as its page does, running, and says when it tries; the person has nothing to do.
  it("lists a run waiting to try a step again as running, with when it tries", async () => {
    const { app, db } = harness();
    db.exec(
      'INSERT INTO projects VALUES (\'p1\',\'First\',\'16:9\',\'{"title":"First","format":"16:9","sources":{"research":"off","article":"provide","audio":"generate","images":"provide","thumbnail":"off","video":"generate"},"imagePrompts":[],"values":{},"provided":{},"silenceGapSeconds":3,"rendered":{}}\',\'2026-09-01\',\'2026-09-01\')',
    );
    db.exec(
      "INSERT INTO stages (id, project_id, kind, source, state, retry_at) VALUES ('s1','p1','article','provide','provided',NULL), ('s2','p1','audio','generate','pending','2026-09-02T10:05:00.000Z'), ('s3','p1','images','provide','provided',NULL), ('s4','p1','video','generate','pending',NULL)",
    );
    const listed = (
      (await (await app.request("/api/projects")).json()) as { projects: ProjectListing[] }
    ).projects[0];
    const page = (await (await app.request("/api/projects/p1")).json()) as {
      project: ProjectSummary;
    };
    expect(listed).toMatchObject({ status: "running", retryAt: "2026-09-02T10:05:00.000Z" });
    expect(page.project.status).toBe("running");
    if (listed === undefined) throw new Error("no row");
    expect(projectStateWord(listed)).toBe("Waiting to try again");
    expect(waitsForPerson(listed)).toBe(false);
    expect(queuedRun(listed)).toBe(false);
    // Another step at work: the run reads Running again, with no wait to tell.
    db.exec("UPDATE stages SET state='running' WHERE kind='video'");
    const working = (
      (await (await app.request("/api/projects")).json()) as { projects: ProjectListing[] }
    ).projects[0];
    expect(working?.status).toBe("running");
    expect(working).not.toHaveProperty("retryAt");
  });

  // The person's decision (2026-10-11): a step failed while another waits is told right away,
  // though a third still runs, and While you were away counts it by `stepFailures`; one failed in
  // a run with nothing waiting is the run's end notice to tell.
  it("lists each step failed beside a wait while the run still runs, and none with nothing waiting", async () => {
    const { app, db } = harness();
    db.exec(
      'INSERT INTO projects VALUES (\'p1\',\'First\',\'16:9\',\'{"title":"First","format":"16:9","sources":{"research":"off","article":"provide","audio":"generate","images":"provide","thumbnail":"generate","video":"generate"},"imagePrompts":[],"values":{},"provided":{},"silenceGapSeconds":3,"rendered":{}}\',\'2026-09-01\',\'2026-09-01\')',
    );
    db.exec("PRAGMA foreign_keys=OFF");
    db.exec("INSERT INTO project_heads VALUES ('p1','r1')");
    db.exec(
      "INSERT INTO stages (id, project_id, kind, source, state, finished_at) VALUES ('s1','p1','article','provide','done',NULL), ('s2','p1','audio','generate','failed','2026-09-01T10:00:00.000Z'), ('s3','p1','images','provide','pending',NULL), ('s4','p1','thumbnail','generate','running',NULL), ('s5','p1','video','generate','pending',NULL)",
    );
    const listed = async () =>
      ((await (await app.request("/api/projects")).json()) as { projects: ProjectListing[] })
        .projects[0];
    const plain = await listed();
    expect(plain?.status).toBe("running");
    expect(plain).not.toHaveProperty("stepFailures");
    db.exec(
      "INSERT INTO review_checkpoints (project_id,revision_id,checkpoint_id,stage,work_id,fingerprint,state,created_at) VALUES ('p1','r1','images-gate','images','w1','" +
        "a".repeat(64) +
        "','held','2026-09-01')",
    );
    const beside = await listed();
    expect(beside?.status).toBe("running");
    expect(beside).not.toHaveProperty("stepFailed");
    expect(beside?.stepFailures).toEqual(["audio@2026-09-01T10:00:00.000Z"]);
    // Paused, the run is the person's to resume: nothing is told beside its wait.
    db.exec("INSERT INTO project_controls (project_id, paused) VALUES ('p1', 1)");
    const paused = await listed();
    expect(paused?.status).toBe("paused");
    expect(paused).not.toHaveProperty("stepFailed");
    expect(paused).not.toHaveProperty("stepFailures");
  });

  // What a restart leaves: a step held for Continue the run, and the video's step still allowed
  // behind it. Nothing moves it on by itself, so both say Stopped and the page offers Continue.
  it("says a run a restart held is stopped, on the list and the page, and offers Continue", async () => {
    const { app, db } = harness();
    db.exec(
      'INSERT INTO projects VALUES (\'p1\',\'First\',\'16:9\',\'{"title":"First","format":"16:9","sources":{"research":"off","article":"provide","audio":"provide","images":"provide","thumbnail":"off","video":"generate"},"imagePrompts":[],"values":{},"provided":{},"silenceGapSeconds":3,"rendered":{}}\',\'2026-09-01\',\'2026-09-01\')',
    );
    db.exec("PRAGMA foreign_keys=OFF");
    db.exec("INSERT INTO project_heads VALUES ('p1','r1')");
    db.exec(
      "INSERT INTO stages (id, project_id, kind, source, state) VALUES ('s1','p1','article','provide','done'), ('s2','p1','images','provide','pending'), ('s3','p1','video','generate','pending')",
    );
    const work = (id: string, stage: string, dispatch: string) => {
      db.prepare(
        "INSERT INTO revision_work(id,project_id,revision_id,stage_id,kind,fingerprint,state,dispatch_state,recipe_context,created_at) VALUES (?,'p1','r1',?,'images',?,'pending',?,'{}','2026-09-01')",
      ).run(id, stage, id, dispatch);
      db.prepare(
        "INSERT INTO revision_work_reservations(project_id,revision_id,work_key,work_id,fingerprint) VALUES ('p1','r1',?,?,?)",
      ).run(id, id, id);
    };
    work("w-images", "s2", "held");
    work("w-video", "s3", "allowed");
    const list = (await (await app.request("/api/projects")).json()) as {
      projects: ProjectSummary[];
    };
    const page = (await (await app.request("/api/projects/p1")).json()) as {
      project: ProjectSummary;
      resumable: boolean;
    };
    expect(list.projects[0]?.stopped).toBe(true);
    expect(page.project.stopped).toBe(true);
    expect(page.resumable).toBe(true);
    // Continued, the held step is allowed again and the run goes on by itself.
    db.exec("UPDATE revision_work SET dispatch_state='allowed'");
    const after = (await (await app.request("/api/projects/p1")).json()) as {
      project: ProjectSummary;
      resumable: boolean;
    };
    expect(after.project.stopped).toBeUndefined();
    expect(after.resumable).toBe(false);
  });

  // An uploaded video left paused, with only leftover steps nobody admitted, is finished.
  it("lists an uploaded, paused project with nothing admitted as done", async () => {
    const { app, db } = harness();
    db.exec(
      'INSERT INTO projects VALUES (\'p1\',\'First\',\'16:9\',\'{"title":"First","format":"16:9","sources":{"research":"off","article":"provide","audio":"provide","images":"provide","thumbnail":"off","video":"generate"},"imagePrompts":[],"values":{},"provided":{},"silenceGapSeconds":3,"rendered":{}}\',\'2026-09-01\',\'2026-09-01\')',
    );
    db.exec(
      "INSERT INTO stages (id, project_id, kind, source, state) VALUES ('s3','p1','video','generate','pending')",
    );
    db.exec("INSERT INTO project_controls (project_id, paused) VALUES ('p1', 1)");
    const status = async () =>
      ((await (await app.request("/api/projects")).json()) as { projects: { status: string }[] })
        .projects[0]?.status;
    expect(await status()).toBe("paused");
    db.exec("INSERT INTO project_uploads (project_id, uploaded_at) VALUES ('p1','2026-09-01')");
    expect(await status()).toBe("done");
  });

  // A restart stopped it before the upload: what it left was never admitted, so the list says
  // Done, not Stopped.
  it("lists an uploaded project a restart stopped with nothing admitted as done, not stopped", async () => {
    const { app, db } = harness();
    db.exec(
      'INSERT INTO projects VALUES (\'p1\',\'First\',\'16:9\',\'{"title":"First","format":"16:9","sources":{"research":"off","article":"provide","audio":"provide","images":"provide","thumbnail":"off","video":"generate"},"imagePrompts":[],"values":{},"provided":{},"silenceGapSeconds":3,"rendered":{}}\',\'2026-09-01\',\'2026-09-01\')',
    );
    db.exec("PRAGMA foreign_keys=OFF");
    db.exec("INSERT INTO project_heads VALUES ('p1','r1')");
    db.exec(
      "INSERT INTO stages (id, project_id, kind, source, state) VALUES ('s1','p1','article','provide','done'), ('s3','p1','video','generate','pending')",
    );
    const listed = async () =>
      (
        (await (await app.request("/api/projects")).json()) as {
          projects: { status: string; stopped?: boolean }[];
        }
      ).projects[0];
    expect(await listed()).toMatchObject({ status: "pending", stopped: true });
    db.exec("INSERT INTO project_uploads (project_id, uploaded_at) VALUES ('p1','2026-09-01')");
    const after = await listed();
    expect(after?.status).toBe("done");
    expect(after?.stopped).toBeUndefined();
  });

  // Renaming a finished project with a PDF: the PDF prints the title, so the save marks it
  // outdated and its step goes back to pending, held for the person and admitted by no one.
  // That is a finished project with an outdated file (its page offers to make the PDF again,
  // cost first), not a run that stopped: the list, the page and Continue the run agree.
  it("reads a finished project an edit left with an outdated file as done, not stopped", async () => {
    const { app, db } = harness();
    db.exec(
      'INSERT INTO projects VALUES (\'p1\',\'Renamed\',\'16:9\',\'{"title":"Renamed","format":"16:9","sources":{"research":"off","article":"provide","audio":"provide","images":"provide","thumbnail":"off","video":"generate","document":"generate"},"imagePrompts":[],"values":{},"provided":{},"silenceGapSeconds":3,"rendered":{}}\',\'2026-09-01\',\'2026-09-01\')',
    );
    db.exec("PRAGMA foreign_keys=OFF");
    db.exec("INSERT INTO project_heads VALUES ('p1','r2')");
    db.exec(
      "INSERT INTO stages (id, project_id, kind, source, state) VALUES ('s1','p1','article','provide','done'), ('s3','p1','video','generate','done'), ('s4','p1','document','generate','pending')",
    );
    db.exec(
      "INSERT INTO revision_work(id,project_id,revision_id,stage_id,kind,fingerprint,state,dispatch_state,created_at) VALUES ('w-pdf','p1','r2','s4','document','f2','pending','held','2026-09-02')",
    );
    db.exec(
      "INSERT INTO revision_work_reservations(project_id,revision_id,work_key,work_id,fingerprint) VALUES ('p1','r2','document:pdf','w-pdf','f2')",
    );
    const pdf = (state: string) =>
      db
        .prepare(
          "INSERT INTO revision_outputs(id,project_id,revision_id,slot,work_key,asset_id,fingerprint,state,descriptor,selected,created_at) VALUES ('o-pdf','p1','r2','document_pdf','document:pdf','a-pdf','f1',?,?,1,'2026-09-01')",
        )
        .run(state, JSON.stringify({ stageKind: "document", role: "document_pdf" }));
    const read = async () => {
      const list = (await (await app.request("/api/projects")).json()) as {
        projects: { status: string; stopped?: boolean }[];
      };
      const page = (await (await app.request("/api/projects/p1")).json()) as {
        project: { status: string; stopped?: boolean };
        resumable: boolean;
      };
      return {
        list: list.projects[0]?.status,
        listStopped: list.projects[0]?.stopped,
        page: page.project.status,
        resumable: page.resumable,
      };
    };
    // Never made before: the PDF is work the run still owes, and Continue the run makes it.
    expect(await read()).toEqual({
      list: "pending",
      listStopped: true,
      page: "pending",
      resumable: true,
    });
    pdf("outdated");
    expect(await read()).toEqual({
      list: "done",
      listStopped: undefined,
      page: "done",
      resumable: false,
    });
    // Once the person makes it again, the run admits the step and the project runs.
    db.exec("UPDATE revision_work SET dispatch_state='allowed' WHERE id='w-pdf'");
    expect((await read()).page).toBe("pending");
    // A step a restart held for Continue the run is still a stopped run, outdated file or not.
    db.exec("UPDATE revision_work SET dispatch_state='held', recipe_context='{}' WHERE id='w-pdf'");
    expect(await read()).toMatchObject({ list: "pending", listStopped: true, resumable: true });
  });

  // Its page says the same, each project read alone: another uploaded project with work still
  // to run stays paused beside it.
  it("shows an uploaded, paused project with nothing admitted as done on its page", async () => {
    const { app, db } = harness();
    for (const id of ["p1", "p2"]) {
      db.exec(
        `INSERT INTO projects VALUES ('${id}','First','16:9','{"title":"First","format":"16:9","sources":{"research":"off","article":"provide","audio":"provide","images":"provide","thumbnail":"off","video":"generate"},"imagePrompts":[],"values":{},"provided":{},"silenceGapSeconds":3,"rendered":{}}','2026-09-01','2026-09-01')`,
      );
      db.exec(
        `INSERT INTO stages (id, project_id, kind, source, state) VALUES ('${id}-video','${id}','video','generate','pending')`,
      );
      db.exec(`INSERT INTO project_controls (project_id, paused) VALUES ('${id}', 1)`);
      db.exec(
        `INSERT INTO project_uploads (project_id, uploaded_at) VALUES ('${id}','2026-09-01')`,
      );
    }
    db.exec("PRAGMA foreign_keys=OFF");
    db.exec(
      "INSERT INTO revision_work(id,project_id,revision_id,stage_id,kind,fingerprint,state,dispatch_state,created_at) VALUES ('w2','p2','r2','p2-video','video','f','pending','allowed','2026-09-01')",
    );
    const status = async (id: string) =>
      ((await (await app.request(`/api/projects/${id}`)).json()) as { project: { status: string } })
        .project.status;
    expect(await status("p1")).toBe("done");
    expect(await status("p2")).toBe("paused");
  });

  it("carries no stage rows in the list, because the screen reads none", async () => {
    const { app } = harness();
    const audio = await stage(app, "audio", "narration");
    const image = await stage(app, "images", "a picture");
    await post(app, draft({ provided: { article: "The article.", audio, images: [image] } }));

    const body = (await (await app.request("/api/projects")).json()) as {
      projects: Array<Record<string, unknown>>;
    };

    expect(body.projects[0]).not.toHaveProperty("stages");
    expect(Object.keys(body.projects[0] ?? {}).toSorted()).toEqual([
      "channelId",
      "config",
      "createdAt",
      "format",
      "id",
      "paused",
      "progress",
      "status",
      "title",
      "updatedAt",
      "uploadedAt",
    ]);
    // Started from no template and no channel, it is in the default channel.
    expect(body.projects[0]).toMatchObject({
      channelId: "00000000-0000-4000-8000-000000000001",
      uploadedAt: null,
    });
  });

  // A finished row says what it made, how long the video runs and when it finished, so thirty
  // finished projects can be told apart without opening one; a run that made its video but lost
  // a step names the step; the bundled samples say they are samples.
  it("says what a finished run made, how long and when, which step failed, and which are samples", async () => {
    const { app, db } = harness();
    const config = (title: string) =>
      JSON.stringify({
        title,
        format: "16:9",
        sources: {
          research: "off",
          article: "provide",
          audio: "provide",
          images: "provide",
          thumbnail: "off",
          video: "generate",
          document: "generate",
        },
        imagePrompts: [],
        values: {},
        provided: {},
        silenceGapSeconds: 3,
        rendered: {},
      });
    for (const [id, title, at] of [
      ["p1", "Done", "2026-09-01"],
      ["p2", "Partial", "2026-09-02"],
      ["p3", "Running", "2026-09-03"],
    ] as const)
      db.prepare(
        "INSERT INTO projects (id, title, format, config, created_at, updated_at) VALUES (?,?,'16:9',?,?,?)",
      ).run(id, title, config(title), at, at);
    const stageRow = db.prepare(
      "INSERT INTO stages (id, project_id, kind, source, state, finished_at) VALUES (?,?,?,?,?,?)",
    );
    stageRow.run("a1", "p1", "audio", "generate", "done", "2026-09-27T17:18:00.000Z");
    stageRow.run("a2", "p1", "video", "generate", "done", "2026-09-27T17:22:21.000Z");
    stageRow.run("a3", "p1", "document", "generate", "done", "2026-09-27T17:20:00.000Z");
    stageRow.run("b1", "p2", "video", "generate", "done", "2026-09-28T09:00:00.000Z");
    stageRow.run("b2", "p2", "document", "generate", "failed", "2026-09-28T09:05:00.000Z");
    stageRow.run("c1", "p3", "audio", "generate", "done", "2026-09-29T09:00:00.000Z");
    stageRow.run("c2", "p3", "video", "generate", "running", null);
    const outputRow = db.prepare(
      "INSERT INTO outputs (id, project_id, stage_kind, role, path, bytes, duration_ms, created_at) VALUES (?,?,?,?,?,1,?,'t')",
    );
    outputRow.run("o1", "p1", "video", "video", "video.mp4", 185_233);
    outputRow.run("o2", "p1", "video", "short_video", "short-1.mp4", 44_200);
    outputRow.run("o3", "p1", "video", "short_video", "short-2.mp4", 40_100);
    outputRow.run("o4", "p1", "document", "document_pdf", "article.pdf", null);
    outputRow.run("o5", "p2", "video", "video", "video.mp4", 61_000);
    outputRow.run("o6", "p2", "audio", "audio_mp3", "narration.mp3", 61_000);
    writeSampleRecord(db, { projectId: "p1", seededAt: "2026-09-27T17:00:00.000Z" }, "library");

    const body = (await (await app.request("/api/projects")).json()) as {
      projects: ProjectListing[];
    };
    const row = (id: string) => body.projects.find((one) => one.id === id);

    expect(row("p1")).toMatchObject({
      status: "done",
      sample: true,
      finishedAt: "2026-09-27T17:22:21.000Z",
      durationSeconds: 185,
      outputs: { video: true, shorts: 2, pdf: true, audio: false },
    });
    expect(row("p1")).not.toHaveProperty("failedSteps");
    expect(row("p2")).toMatchObject({
      status: "partial",
      finishedAt: "2026-09-28T09:05:00.000Z",
      durationSeconds: 61,
      outputs: { video: true, shorts: 0, pdf: false, audio: true },
      failedSteps: ["document"],
    });
    expect(row("p2")).not.toHaveProperty("sample");
    // Still running: nothing finished to date it by.
    expect(row("p3")?.status).toBe("running");
    expect(row("p3")).not.toHaveProperty("finishedAt");
    expect(row("p3")).not.toHaveProperty("outputs");
  });

  // Remake outdated on the list has something to remake only where an edit left the current
  // version's output outdated.
  it("says which projects hold an outdated output in their current version", async () => {
    const { app, db } = harness();
    for (const id of ["p1", "p2"])
      db.prepare(
        "INSERT INTO projects (id, title, format, config, created_at, updated_at) VALUES (?,?,'16:9',?,'2026-09-01','2026-09-01')",
      ).run(
        id,
        id,
        '{"title":"First","format":"16:9","sources":{"research":"off","article":"provide","audio":"provide","images":"provide","thumbnail":"off","video":"generate"},"imagePrompts":[],"values":{},"provided":{},"silenceGapSeconds":3,"rendered":{}}',
      );
    db.exec("PRAGMA foreign_keys=OFF");
    for (const [project, revision] of [
      ["p1", "r1"],
      ["p2", "r2"],
    ] as const) {
      db.prepare(
        "INSERT INTO project_revisions (id, project_id, config, content, fingerprints, created_at) VALUES (?,?,'{}','{}','{}','t')",
      ).run(revision, project);
      db.prepare("INSERT INTO project_heads (project_id, revision_id) VALUES (?,?)").run(
        project,
        revision,
      );
    }
    const outputRow = db.prepare(
      "INSERT INTO revision_outputs (id, project_id, revision_id, slot, work_key, asset_id, fingerprint, state, descriptor, selected, created_at) VALUES (?,?,?,'video','video','a','f',?,'{}',?,'t')",
    );
    outputRow.run("x1", "p1", "r1", "outdated", 1);
    // An older output no longer selected says nothing.
    outputRow.run("x2", "p2", "r2", "outdated", 0);
    db.exec("PRAGMA foreign_keys=ON");

    const body = (await (await app.request("/api/projects")).json()) as {
      projects: ProjectListing[];
    };

    expect(body.projects.find((one) => one.id === "p1")?.outdated).toBe(true);
    expect(body.projects.find((one) => one.id === "p2")).not.toHaveProperty("outdated");
  });

  // The list once sent every project's whole configuration, rendered prompts and provided
  // text included. A row carries the three settings the list screens read.
  it("carries only the list's settings, not the rendered prompts or provided text", async () => {
    const { app, db } = harness();
    const config = {
      title: "First",
      format: "16:9",
      sources: {
        research: "off",
        article: "provide",
        audio: "generate",
        images: "off",
        thumbnail: "off",
        video: "off",
      },
      articlePrompt: "Documentary dossier",
      imagePrompts: [],
      values: {},
      provided: { article: "A very long provided article." },
      silenceGapSeconds: 3,
      imageSeconds: 15,
      zoomPercent: 22.5,
      motionStyle: "zoom",
      edgeSilenceSeconds: 0,
      voices: { ...defaultVoicesSettings("audiobook"), book: { title: "The Book", chapter: 2 } },
      rendered: { article: "The whole rendered prompt." },
    };
    db.prepare(
      "INSERT INTO projects (id, title, format, config, created_at, updated_at) VALUES ('p1','First','16:9',?,'2026-09-01','2026-09-01')",
    ).run(JSON.stringify(config));

    const body = (await (await app.request("/api/projects")).json()) as {
      projects: Array<{ config: Record<string, unknown> }>;
    };

    expect(body.projects[0]?.config).toEqual({
      sources: config.sources,
      articlePrompt: "Documentary dossier",
      voices: { book: { title: "The Book", chapter: 2 } },
    });
  });
});

// Refused while running, otherwise the rows and the folder go.
describe("DELETE /api/projects/:id", () => {
  async function made(app: Harness["app"]): Promise<string> {
    const audio = await stage(app, "audio", "narration");
    const image = await stage(app, "images", "a picture");
    const created = (await (
      await post(app, draft({ provided: { article: "The article.", audio, images: [image] } }))
    ).json()) as { project: { id: string } };
    return created.project.id;
  }

  it("moves the project to the trash once the run has stopped", async () => {
    const { app, db } = harness();
    const id = await made(app);
    db.prepare("UPDATE stages SET state = 'done' WHERE project_id = ?").run(id);

    const response = await app.request(`/api/projects/${id}`, {
      method: "DELETE",
      headers: { "x-slopify-client": "test" },
    });

    expect(response.status).toBe(204);
    expect(await (await app.request("/api/projects")).json()).toEqual({ projects: [] });
    // Kept for Settings → Trash: rows and files stay until Delete now or the daily purge.
    expect(db.prepare("SELECT count(*) AS n FROM outputs").get()).not.toEqual({ n: 0 });
    const opened = await app.request(`/api/projects/${id}`);
    expect(opened.status).toBe(404);
    expect(await opened.json()).toMatchObject({
      detail: expect.stringMatching(/Settings → Trash/),
    });
    const again = await app.request(`/api/projects/${id}`, {
      method: "DELETE",
      headers: { "x-slopify-client": "test" },
    });
    expect(again.status).toBe(404);
  });

  it("refuses while the run is still going, and names the way out", async () => {
    const { app, db } = harness();
    const id = await made(app);

    const response = await app.request(`/api/projects/${id}`, {
      method: "DELETE",
      headers: { "x-slopify-client": "test" },
    });

    expect(response.status).toBe(409);
    expect(response.headers.get("content-type")).toBe("application/problem+json");
    expect(await response.json()).toMatchObject({ detail: /Cancel the run first/ });
    expect(db.prepare("SELECT count(*) AS n FROM projects").get()).toEqual({ n: 1 });
  });

  it("says so when no project has that id", async () => {
    const { app } = harness();

    const response = await app.request("/api/projects/nope", {
      method: "DELETE",
      headers: { "x-slopify-client": "test" },
    });

    expect(response.status).toBe(404);
  });

  it("refuses an id that is not one at all", async () => {
    const { app } = harness();

    const response = await app.request("/api/projects/..%2Fetc", {
      method: "DELETE",
      headers: { "x-slopify-client": "test" },
    });

    expect(response.status).toBe(400);
  });
});

describe("GET /api/projects/:id", () => {
  it("answers with the project, its stages, and its outputs", async () => {
    const { app } = harness();
    const audio = await stage(app, "audio", "narration");
    const image = await stage(app, "images", "a picture");
    const created = (await (
      await post(app, draft({ provided: { article: "The article.", audio, images: [image] } }))
    ).json()) as { project: { id: string } };

    const response = await app.request(`/api/projects/${created.project.id}`);

    expect(response.status).toBe(200);
    const read = (await response.json()) as {
      project: { id: string; status: string };
      stages: unknown[];
      outputs: Array<{ role: string; path: string }>;
    };
    expect(read.project.id).toBe(created.project.id);
    expect(read.stages).toHaveLength(7);
    expect(read.outputs.map((output) => `${output.role}:${output.path}`)).toEqual([
      "article_txt:article.txt",
      "audio_body:audio-body.bin",
      "image:images/001.bin",
    ]);
  });

  it("says so when no project has that id", async () => {
    const { app } = harness();

    const response = await app.request("/api/projects/nope");

    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toBe("application/problem+json");
  });
});

describe("subtitle admission", () => {
  it("rejects an unavailable font before creating or starting a paid run", async () => {
    const one = harness();
    const response = await one.app.request("/api/projects", {
      method: "POST",
      headers: { "x-slopify-client": "test", "content-type": "application/json" },
      body: JSON.stringify(
        draft({
          subtitles: {
            mode: "files",
            language: "en",
            fontId: "missing",
            fontSize: 48,
            position: "bottom",
          },
        }),
      ),
    });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("subtitles.fontId");
    expect(one.ticked).toEqual([]);
    expect(one.db.prepare("SELECT count(*) AS n FROM projects").get()?.n).toBe(0);
  });
});

describe("planning and batch admission", () => {
  async function generating(app: Harness["app"], over: Partial<RunDraft>): Promise<RunDraft> {
    const response = await app.request("/api/prompts", {
      method: "POST",
      headers: { "x-slopify-client": "test", "content-type": "application/json" },
      body: JSON.stringify({
        kind: "article",
        name: "Dossier",
        body: "Compose a dossier on {{topic}}.",
      }),
    });
    expect(response.status).toBe(201);
    return draft({
      sources: {
        research: "off",
        article: "generate",
        audio: "off",
        images: "off",
        thumbnail: "off",
        video: "off",
      },
      llm: { provider: "openrouter", model: "m" },
      articlePrompt: "Dossier",
      provided: {},
      ...over,
    });
  }
  it("estimates without creating a project or starting the runner", async () => {
    const h = harness();
    const configured = await generating(h.app, { values: { topic: "Arda" } });
    const response = await h.app.request("/api/projects/estimate", {
      method: "POST",
      headers: { "x-slopify-client": "test", "content-type": "application/json" },
      body: JSON.stringify({ draft: configured, expectedWords: 5000 }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ estimates: [{ expectedWords: 5000 }] });
    expect(h.db.prepare("SELECT * FROM projects").all()).toHaveLength(0);
    expect(h.ticked).toHaveLength(0);
    h.db.close();
  });
  it("rejects an incomplete batch atomically, then renders distinct keyword snapshots once", async () => {
    const h = harness();
    const configured = await generating(h.app, { values: { topic: "Arda" } });
    const requestId = "6b7f00c7-c213-43b2-b263-260381f135e6";
    const submit = (values: string) =>
      h.app.request("/api/projects/batch", {
        method: "POST",
        headers: { "x-slopify-client": "test", "content-type": "application/json" },
        body: JSON.stringify({
          requestId,
          draft: configured,
          items: [
            { title: "Arda", values: { topic: "Arda" } },
            { title: "Gondor", values: { topic: values } },
          ],
        }),
      });
    expect((await submit("")).status).toBe(400);
    expect(h.db.prepare("SELECT * FROM projects").all()).toHaveLength(0);
    expect(h.ticked).toHaveLength(0);
    const accepted = await submit("Gondor");
    expect(accepted.status).toBe(201);
    expect(h.ticked).toHaveLength(1);
    const queue = (await accepted.json()) as { queue: { projectId: string }[] };
    const second = h.db
      .prepare("SELECT config FROM projects WHERE id=?")
      .get(queue.queue[1]?.projectId ?? "");
    expect(JSON.parse(String(second?.config))).toMatchObject({
      values: { topic: "Gondor" },
      rendered: { article: "Compose a dossier on Gondor." },
    });
    expect((await submit("Gondor")).status).toBe(200);
    expect(h.ticked).toHaveLength(1);
    expect(h.db.prepare("SELECT * FROM projects").all()).toHaveLength(2);
    h.db.close();
  });
});

describe("cast voices on API starts", () => {
  // The Play review refreshes cast speakers from the cast (`play-drafts/review-inputs.ts`), and
  // schedules go through that review; a draft sent whole to the API must get the same.
  it("gives cast speakers the cast's current voice on a single start and on a batch", async () => {
    const h = harness();
    const castId = "0b8f6f0e-6a4b-4f55-9f0e-3d7c2b0a1c11";
    const voice = { provider: "openai-tts", model: "tts-1", voice: "alloy" };
    expect(
      createCastMember({ db: h.db, clock, uuid: randomUUID }, defaultChannelId, {
        id: castId,
        kind: "character",
        name: "Ada",
        voice: { ...voice, voice: "nova", pace: 1.1 },
      }).ok,
    ).toBe(true);
    const voiced = draft({
      sources: {
        research: "off",
        article: "provide",
        audio: "generate",
        images: "off",
        thumbnail: "off",
        video: "off",
      },
      audio: voice,
      voices: {
        ...defaultVoicesSettings("podcast"),
        // Saved in a template before the cast member's voice changed.
        speakers: [
          { id: "cast-0b8f6f0e", name: "Ada", role: "host", voice, castId },
          { id: "sam", name: "Sam", role: "host", voice: { ...voice, voice: "echo" } },
        ],
      },
    });
    const speakersOf = (id: string) =>
      (
        JSON.parse(
          String(h.db.prepare("SELECT config FROM projects WHERE id=?").get(id)?.config),
        ) as RunDraft
      ).voices?.speakers.map((one) => [one.id, one.voice.voice, one.pace]);

    const single = await post(h.app, voiced);
    expect(single.status).toBe(201);
    const created = (await single.json()) as { project: { id: string } };
    expect(speakersOf(created.project.id)).toEqual([
      ["cast-0b8f6f0e", "nova", 1.1],
      ["sam", "echo", undefined],
    ]);

    const batch = await h.app.request("/api/projects/batch", {
      method: "POST",
      headers: { "x-slopify-client": "test", "content-type": "application/json" },
      body: JSON.stringify({
        requestId: "4f1c2d3e-5a6b-4c7d-8e9f-0a1b2c3d4e5f",
        draft: voiced,
        items: [
          { title: "One", values: {} },
          { title: "Two", values: {} },
        ],
      }),
    });
    expect(batch.status).toBe(201);
    const { queue } = (await batch.json()) as { queue: { projectId: string }[] };
    expect(queue.map((entry) => speakersOf(entry.projectId)?.[0])).toEqual([
      ["cast-0b8f6f0e", "nova", 1.1],
      ["cast-0b8f6f0e", "nova", 1.1],
    ]);
    h.db.close();
  });
});

describe("character chunking admission", () => {
  it.each([1200, 0, -1, 1.5, 1000001])(
    "validates and preserves the character count %s",
    async (characters) => {
      const { app, db, ticked } = harness();
      const response = await post(
        app,
        draft({
          sources: {
            research: "off",
            article: "provide",
            audio: "generate",
            images: "off",
            thumbnail: "off",
            video: "off",
          },
          audio: { provider: "openai-tts", model: "tts-1", voice: "alloy" },
          chunking: { mode: "characters", characters },
        }),
      );
      expect(response.status).toBe(characters === 1200 ? 201 : 400);
      if (characters === 1200) {
        const body = (await response.json()) as { project: ProjectSummary };
        expect(body.project.config.chunking).toEqual({ mode: "characters", characters: 1200 });
      } else expect(ticked).toHaveLength(0);
      db.close();
    },
  );
});
