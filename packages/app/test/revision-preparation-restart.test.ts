import { join } from "node:path";
import { expect, it } from "vitest";
import { fakeLlm } from "../src/adapters/fake/llm.js";
import { fakeTts } from "../src/adapters/fake/tts.js";
import { openDb } from "../src/kernel/db/index.js";
import { recoverWork } from "../src/slices/rebuild/repo.js";
import { executionPlan, executionView } from "../src/slices/rebuild/runtime-plan.js";
import { previewRebuild } from "../src/slices/rebuild/service.js";
import { preparationFixture } from "./revision-preparation.fake.js";
import { current, deferred, save, start, tone } from "./revision-rebuild.fake.js";

it.each([false, true])(
  "recovers persisted preparation without automatic resubmission (uncertain=%s)",
  async (uncertain) => {
    const entered = deferred<void>();
    const gate = deferred<void>();
    const llm = fakeLlm({
      deltas: ['{"cues":[{"sentence":1,"kind":"instruction","text":"calm"}]}'],
    });
    const audio = fakeTts({ bytesFor: () => [tone()] });
    const h = await preparationFixture({
      llm: () => ({
        ...llm,
        complete: async function* (request) {
          entered.resolve();
          if (uncertain) await gate.promise;
          yield* llm.complete(request);
        },
      }),
      tts: () => audio,
    });
    let reopened: ReturnType<typeof openDb> | undefined;
    let next: ReturnType<typeof h.compose> | undefined;
    try {
      const key = executionPlan(h.deps, h.view, h.catalogue).recipes.find(
        (row) => row.input.kind === "llm",
      )?.key;
      if (!key) throw new Error("Missing preparation");
      await start(h.deps, h.projectId, [key]);
      const snapshotCatalogue = h.deps.db
        .prepare(
          "SELECT recipe_context FROM revision_work WHERE recipe_context IS NOT NULL ORDER BY rowid DESC LIMIT 1",
        )
        .get()?.recipe_context;
      expect(JSON.parse(String(snapshotCatalogue)).tts).toEqual(h.catalogue.tts);
      if (uncertain) await entered.promise;
      else await h.runner.settled();
      expect(audio.calls()).toBe(0);
      const snapshot = join(h.deps.paths.dataDir, "preparation.sqlite");
      h.deps.db.prepare("VACUUM INTO ?").run(snapshot);
      gate.resolve();
      await h.runner.settled();
      const before = llm.calls();
      reopened = openDb(snapshot);
      recoverWork(reopened);
      next = h.compose({ ...h.deps, db: reopened });
      next.setCatalogue(h.catalogue);
      next.runner.tick(h.projectId);
      await next.runner.settled();
      expect(llm.calls()).toBe(before);
      expect(audio.calls()).toBe(0);
      const preview = await previewRebuild(next.deps, {
        projectId: h.projectId,
        baseRevisionId: current(next.deps, h.projectId).revision.id,
        request: { kind: "selected", workKeys: ["export:wav"] },
      });
      if (!preview.ok) throw new Error(JSON.stringify(preview));
      expect(preview.value.warnings.some((warning) => /charg/i.test(warning))).toBe(uncertain);
      await start(next.deps, h.projectId, ["export:wav"]);
      await next.runner.settled();
      expect(llm.calls()).toBe(before + (uncertain ? 1 : 0));
      expect(audio.calls()).toBeGreaterThan(0);
      expect(
        current(next.deps, h.projectId).outputs.some(
          (row) => row.selected && row.available && row.output.role === "audio_export",
        ),
      ).toBe(true);
    } finally {
      gate.resolve();
      await h.runner.settled();
      await next?.runner.settled();
      next?.audioPreviews.close();
      reopened?.close();
      h.audioPreviews.close();
      h.close();
    }
  },
  30000,
);

// The steps that join a prepared narration's chunks (`audio:body:concat`, `level:body`) can be
// admitted while the article is not written yet, so the version that admitted them plans the
// narration as one deferred placeholder (`audio:body:future`). Carried to later versions, Choose
// what to make again kept each step with that version's plan, whose prerequisite the head no
// longer has, and refused: a restart left a made-ahead video Stopped and Continue the run could not
// release it, its narration never voiced (Shanatar, 2026-12-07).
it("continues joining steps admitted before the article existed", async () => {
  const voicing = deferred<void>();
  const entered = deferred<void>();
  const audio = fakeTts({ bytesFor: () => [tone()] });
  const h = await preparationFixture({
    llm: () =>
      fakeLlm({ deltas: ['{"cues":[{"sentence":1,"kind":"instruction","text":"calm"}]}'] }),
    tts: () => ({
      ...audio,
      synthesize: async (request) => {
        entered.resolve();
        await voicing.promise;
        return audio.synthesize(request);
      },
    }),
  });
  try {
    // The same project before its article was written: it plans the narration as the placeholder.
    const written = current(h.deps, h.projectId).revision;
    const unwritten = await save(h.deps, h.projectId, {
      config: { ...written.config, provided: { ...written.config.provided, article: "" } },
      content: written.content,
    });
    await save(h.deps, h.projectId, { config: written.config, content: written.content });
    await start(h.deps, h.projectId, ["export:wav"]);
    await entered.promise;
    const head = current(h.deps, h.projectId).revision.id;
    // As a run that admitted them before its article was written leaves them: the joining steps,
    // carried to the head unfinished, belong to the version without the article.
    const moved = h.deps.db
      .prepare(
        "UPDATE revision_work SET revision_id=? WHERE id IN (SELECT work_id FROM revision_work_reservations WHERE revision_id=? AND work_key IN ('audio:body:concat','level:body'))",
      )
      .run(unwritten.revision.id, head);
    expect(Number(moved.changes)).toBeGreaterThan(0);
    // What boot does before anything runs: every unfinished step is held.
    recoverWork(h.deps.db);
    voicing.resolve();
    await h.runner.settled();
    const preview = await previewRebuild(h.deps, {
      projectId: h.projectId,
      baseRevisionId: head,
      request: { kind: "allAffected" },
    });
    expect(preview).toMatchObject({ ok: true });
    await start(
      h.deps,
      h.projectId,
      preview.ok
        ? preview.value.work.filter((row) => row.disposition !== "reuse").map((row) => row.key)
        : [],
    );
    await h.runner.settled();
    // The narration is voiced and joined.
    expect(
      current(h.deps, h.projectId).outputs.some(
        (row) => row.selected && row.available && row.workKey === "audio:body:concat",
      ),
    ).toBe(true);
  } finally {
    voicing.resolve();
    await h.runner.settled();
    h.audioPreviews.close();
    h.close();
  }
}, 30000);
