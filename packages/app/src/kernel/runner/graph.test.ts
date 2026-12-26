import { describe, expect, it } from "vitest";
import type { StageKind, StageState } from "../pipeline.js";
import { stageKinds } from "../pipeline.js";
import { dependenciesOf, deps, derive, progressOf, releases, satisfied } from "./graph.js";

// A stage not named is waiting, except the document: most runs don't ask for one.
function stages(states: Partial<Record<StageKind, StageState>>): Array<{
  kind: StageKind;
  state: StageState;
}> {
  return stageKinds.map((kind) => ({ kind, state: states[kind] ?? unnamed(kind) }));
}

function unnamed(kind: StageKind): StageState {
  return kind === "document" ? "skipped" : "pending";
}

describe("deps", () => {
  it("starts images independently and waits for required article before video", () => {
    expect(deps).toEqual({
      research: [],
      article: ["research"],
      audio: ["article"],
      images: [],
      thumbnail: ["article"],
      video: ["article", "audio", "images"],
      document: ["article", "thumbnail"],
    });
  });

  it("lays out the document from the article and cover alone, beside narration and images", () => {
    expect(deps.document).not.toContain("audio");
    expect(deps.document).not.toContain("images");
    expect(deps.document).not.toContain("video");
  });

  it("names a dependency for every stage kind and nothing else", () => {
    expect(Object.keys(deps).sort()).toEqual([...stageKinds].sort());
  });
});

describe("satisfied", () => {
  it("treats done, provided, and skipped alike", () => {
    // Dependencies satisfied by `provided` or `skipped` exactly as by `done`.
    expect(satisfied("done")).toBe(true);
    expect(satisfied("provided")).toBe(true);
    expect(satisfied("skipped")).toBe(true);
  });

  it("does not let a pending, running, failed, or canceled stage release a dependent", () => {
    expect(satisfied("pending")).toBe(false);
    expect(satisfied("running")).toBe(false);
    expect(satisfied("failed")).toBe(false);
    expect(satisfied("canceled")).toBe(false);
  });
});

describe("releases", () => {
  it("lets a failed or canceled thumbnail release the document, which does without a cover", () => {
    expect(releases("document", "thumbnail", "failed")).toBe(true);
    expect(releases("document", "thumbnail", "canceled")).toBe(true);
    expect(releases("document", "thumbnail", "running")).toBe(false);
    expect(releases("document", "thumbnail", "pending")).toBe(false);
  });

  it("keeps every required dependency strict", () => {
    expect(releases("document", "article", "failed")).toBe(false);
    expect(releases("video", "audio", "failed")).toBe(false);
    expect(releases("video", "audio", "done")).toBe(true);
  });
});

describe("derive", () => {
  it("reads running while any stage runs, whatever else has happened", () => {
    expect(derive(stages({ research: "running" }))).toBe("running");
    expect(derive(stages({ research: "failed", article: "running" }))).toBe("running");
    expect(derive(stages({ research: "canceled", article: "running" }))).toBe("running");
    expect(derive(stages({ video: "done", audio: "running" }))).toBe("running");
  });

  it("reads canceled before failed once nothing runs", () => {
    expect(derive(stages({ research: "canceled", article: "failed" }))).toBe("canceled");
  });

  // Taken up again after a cancel, the run goes on until that stage is done; a stage merely
  // left pending by the cancel is not one.
  it("reads pending while a stage taken up again after a cancel waits to run", () => {
    const canceled = stages({ audio: "canceled", images: "pending" });
    expect(derive(canceled)).toBe("canceled");
    expect(
      derive(
        canceled.map((stage) => (stage.kind === "images" ? { ...stage, admitted: true } : stage)),
      ),
    ).toBe("pending");
  });

  // Taken up again and failed, the run failed; a stage that failed before the cancel was canceled
  // with it, so its work is no longer admitted in that state.
  it("reads failed when a stage taken up again after a cancel failed", () => {
    const canceled = stages({ audio: "failed", images: "canceled" });
    expect(derive(canceled)).toBe("canceled");
    expect(
      derive(
        canceled.map((stage) => (stage.kind === "audio" ? { ...stage, admitted: true } : stage)),
      ),
    ).toBe("failed");
  });

  // The person's decision: a failed step ends the run only once nothing else can go on. A step
  // parked on a review it has reached can still go on; one whose inputs failed can't.
  it("reads pending while a stage parked on a review it reached can still go on", () => {
    const parked = (failed: Partial<Record<StageKind, StageState>>, kind: StageKind) =>
      stages(failed).map((stage) => (stage.kind === kind ? { ...stage, parked: true } : stage));
    expect(derive(parked({ audio: "failed", images: "pending", video: "pending" }, "images"))).toBe(
      "pending",
    );
    // The thumbnail is a cover the document can do without (`optionalDeps`).
    expect(
      derive(
        parked(
          { article: "done", thumbnail: "failed", video: "done", document: "pending" },
          "document",
        ),
      ),
    ).toBe("pending");
    expect(
      derive(
        parked({ article: "done", audio: "failed", images: "done", video: "pending" }, "video"),
      ),
    ).toBe("failed");
    expect(derive(parked({ audio: "failed", images: "done" }, "images"))).toBe("failed");
  });

  it("reads failed when a stage failed and none was canceled", () => {
    expect(derive(stages({ audio: "failed", video: "pending" }))).toBe("failed");
  });

  it("reads done with problems when the video was made and another step failed", () => {
    expect(derive(stages({ thumbnail: "failed", video: "done" }))).toBe("partial");
    // A document still waiting beside the failed thumbnail does not undo the finished video.
    expect(derive(stages({ thumbnail: "failed", document: "pending", video: "done" }))).toBe(
      "partial",
    );
  });

  it("falls back to narration, then the article, as the run's main output", () => {
    expect(derive(stages({ video: "skipped", audio: "done", thumbnail: "failed" }))).toBe(
      "partial",
    );
    expect(
      derive(stages({ video: "skipped", audio: "skipped", article: "done", document: "failed" })),
    ).toBe("partial");
    // A set of images with no article is there for its images.
    const off = { video: "skipped", audio: "skipped", article: "skipped" } as const;
    expect(derive(stages({ ...off, images: "done", thumbnail: "failed" }))).toBe("partial");
    expect(derive(stages({ ...off, images: "failed" }))).toBe("failed");
    // Supplied narration is not something the run made.
    expect(derive(stages({ video: "skipped", audio: "provided", images: "failed" }))).toBe(
      "failed",
    );
  });

  it("reads running while a stage waits to try again by itself", () => {
    expect(
      derive([
        { kind: "images", state: "pending", retryAt: "2026-09-27T10:02:00.000Z" },
        { kind: "video", state: "pending" },
      ]),
    ).toBe("running");
    expect(
      derive([{ kind: "images", state: "pending", retryAt: "2026-09-27T10:02:00.000Z" }], true),
    ).toBe("paused");
  });

  it("reads done when every requested stage is satisfied", () => {
    expect(derive(stages({ ...allSatisfied(), video: "done" }))).toBe("done");
    expect(derive(stages({ ...allSatisfied(), video: "pending" }))).toBe("pending");
  });

  it("reads pending for a project whose stages have not started", () => {
    expect(derive(stages({}))).toBe("pending");
  });

  it("reads pending for a project with no stages at all", () => {
    expect(derive([])).toBe("pending");
  });

  it("leaves unfinished work pending when an independent stage finishes", () => {
    expect(derive(stages({ research: "done" }))).toBe("pending");
    expect(derive(stages({ images: "done" }))).toBe("pending");
  });

  it("finishes an article-only run and preserves an explicit pause while draining", () => {
    expect(
      derive(stages({ ...allSatisfied(), audio: "skipped", images: "skipped", video: "skipped" })),
    ).toBe("done");
    expect(derive(stages({ audio: "running" }), true)).toBe("paused");
  });

  // A stage the user supplied or switched off is not a stage the runner carried to the
  // end, so a project that has not started still reads `pending`.
  it("does not read canceled for a project whose only finished stages were provided", () => {
    expect(derive(stages({ ...allSatisfied(), video: "pending" }))).toBe("pending");
  });
});

function allSatisfied(): Partial<Record<StageKind, StageState>> {
  return {
    research: "skipped",
    article: "provided",
    audio: "provided",
    images: "provided",
    thumbnail: "skipped",
  };
}

// The thin meter under a running row on Projects, averaging stage progress.
describe("progressOf", () => {
  function measured(over: Partial<Record<StageKind, readonly [number | null, number | null]>>) {
    return stageKinds.map((kind) => {
      const pair = over[kind];
      return {
        kind,
        state: pair === undefined ? unnamed(kind) : ("running" as StageState),
        progressCurrent: pair?.[0] ?? null,
        progressTotal: pair?.[1] ?? null,
      };
    });
  }

  function settled(states: Partial<Record<StageKind, StageState>>) {
    return stages(states).map((stage) => ({
      ...stage,
      progressCurrent: null,
      progressTotal: null,
    }));
  }

  function every(state: StageState): Partial<Record<StageKind, StageState>> {
    const all: Partial<Record<StageKind, StageState>> = {};
    for (const kind of stageKinds) {
      all[kind] = state;
    }
    return all;
  }

  it("is nothing when every stage is still waiting", () => {
    expect(progressOf(settled({}))).toBe(0);
  });

  it("is everything when every stage has finished", () => {
    expect(progressOf(settled(every("done")))).toBe(1);
  });

  it("counts a finished stage as a whole and a waiting one as nothing", () => {
    expect(progressOf(settled({ research: "done", article: "done", audio: "done" }))).toBe(0.5);
  });

  it("leaves out the stages nothing was asked of, so a short run starts at zero", () => {
    // Research and thumbnail off, article, audio and images supplied: video is the run.
    expect(progressOf(settled(allSatisfied()))).toBe(0);
  });

  it("is everything when nothing at all was asked of the run", () => {
    expect(progressOf(settled(every("skipped")))).toBe(1);
  });

  it("counts a running stage by its own progress", () => {
    expect(progressOf(measured({ research: [1, 4] }))).toBeCloseTo(0.25 / 6, 10);
  });

  it("counts a running stage that has not said how much there is as nothing", () => {
    expect(progressOf(measured({ research: [0, 0] }))).toBe(0);
    expect(progressOf(measured({ research: [3, null] }))).toBe(0);
  });

  it("never runs past the end when a stage reports more than its total", () => {
    expect(progressOf(measured({ research: [9, 4] }))).toBeCloseTo(1 / 6, 10);
  });

  it("counts a failed or canceled stage as nothing, because its work is not done", () => {
    expect(progressOf(settled({ research: "failed", article: "canceled" }))).toBe(0);
  });

  it("has nothing outstanding for a project with no stage rows at all", () => {
    expect(progressOf([])).toBe(1);
  });
});

describe("source-aware dependencies", () => {
  const sources = {
    research: "generate",
    article: "generate",
    audio: "generate",
    images: "generate",
    thumbnail: "from_prompt",
    video: "generate",
  };
  it("starts a prewritten thumbnail independently, while an LLM-written one waits for article", () => {
    expect(dependenciesOf("thumbnail", sources)).toEqual([]);
    expect(dependenciesOf("thumbnail", { ...sources, thumbnail: "prompt_by_llm" })).toEqual([
      "article",
    ]);
  });
  it("exports WAV as soon as article and audio finish even if optional images fail", () => {
    expect(dependenciesOf("video", { ...sources, video: "off" })).toEqual(["article", "audio"]);
  });
  it("waits for the thumbnail only when the document has one as its cover", () => {
    expect(dependenciesOf("document", sources)).toEqual(["article", "thumbnail"]);
    expect(dependenciesOf("document", { ...sources, thumbnail: "off" })).toEqual(["article"]);
  });
});
