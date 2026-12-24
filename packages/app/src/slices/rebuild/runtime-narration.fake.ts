import ffmpegStatic from "ffmpeg-static";
import { expect, vi } from "vitest";
import type { Catalogue } from "../../catalog/schema.js";
import type { AudioPreviewStore } from "../../kernel/audio-preview.js";
import { stageKinds } from "../../kernel/pipeline.js";
import type { Message } from "../../kernel/ports/llm.js";
import type { StageContext } from "../../kernel/runner/index.js";
import type { StageProviders } from "../../kernel/runner/providers.js";
import { claimWork, finishWork, maySubmit } from "../../kernel/runner/work-authority.js";
import type { RunConfig } from "../admission/model.js";
import { ensureBaseline } from "../revisions/adopt.js";
import type { RevisionView } from "../revisions/model.js";
import { currentRevisionId } from "../revisions/repo.js";
import { revisionFixture } from "../revisions/revision.fake.js";
import { getRevisionView } from "../revisions/view.js";
import { resolveFfmpeg } from "../video/ffmpeg.js";
import { smallFramesHere } from "../video/small-frames.fake.js";
import { admitInitialRevision } from "./runtime-admission.js";
import { materializeAdmittedWork } from "./runtime-materialize.js";
import { runRevisionInvocation } from "./runtime-run.js";
import { executionStages, invocationReady } from "./runtime-store.js";

const model = {
  name: "Test",
  enabled: true,
  deprecated: false,
  keywords: [],
  source: "https://example.test",
  pricing: {},
};
export const narrationCatalogue: Catalogue = {
  schemaVersion: 1,
  updatedAt: "2026-09-12",
  providers: { openrouter: { maxConcurrent: 5 }, "openai-tts": { maxConcurrent: 5 } },
  llm: [{ ...model, provider: "openrouter", id: "llm", llm: { webSearch: false, thinking: {} } }],
  tts: [
    { ...model, provider: "openai-tts", id: "tts", tts: { maxCharacters: 4, streaming: true } },
  ],
  image: [],
};
export const preparationCatalogue: Catalogue = {
  ...narrationCatalogue,
  providers: { ...narrationCatalogue.providers, inworld: { maxConcurrent: 5 } },
  tts: [
    {
      ...model,
      provider: "inworld",
      id: "inworld-tts-2",
      tts: { maxCharacters: 24, streaming: true },
    },
  ],
};
function narrationBytes(): Uint8Array {
  const bytes = Buffer.alloc(44 + 1600);
  bytes.write("RIFF");
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(1600, 40);
  return bytes;
}
export async function narrationFixture(
  text = "abcdefgh",
  options: {
    readonly config?: Partial<RunConfig>;
    readonly catalogue?: Catalogue;
    readonly answer?: (key: string, messages: readonly Message[]) => string;
    // Where the narration streams its live previews, as the app's own store.
    readonly audioPreviews?: AudioPreviewStore;
  } = {},
): Promise<
  ReturnType<typeof revisionFixture> & {
    readonly deps: ReturnType<typeof revisionFixture>["deps"] & { readonly ffmpeg: string };
    readonly count: ReturnType<typeof vi.fn>;
    readonly calls: {
      kind: string;
      key: string;
      text: string;
      dialogue?: readonly string[];
      images?: readonly string[];
    }[];
    readonly view: () => RevisionView;
    readonly pump: (limit?: number) => Promise<void>;
  }
> {
  smallFramesHere();
  const h = revisionFixture();
  const count = vi.fn();
  const deps = {
    ...h.deps,
    count,
    ffmpeg: resolveFfmpeg({}, ffmpegStatic),
    ...(options.audioPreviews === undefined ? {} : { audioPreviews: options.audioPreviews }),
  };
  const config = {
    ...h.config,
    sources: { ...h.config.sources, audio: "generate" as const },
    audio: { provider: "openai-tts", model: "tts", voice: "voice" },
    chunking: { mode: "paragraph" as const },
    provided: { article: text },
    ...options.config,
  };
  deps.db
    .prepare("UPDATE projects SET config=? WHERE id=?")
    .run(JSON.stringify(config), h.projectId);
  for (const kind of stageKinds)
    deps.db
      .prepare(
        "INSERT INTO stages(id,project_id,kind,source,state) VALUES (?,?,?,'generate','pending')",
      )
      .run(kind, h.projectId, kind);
  const base = await ensureBaseline(deps, h.projectId);
  if (!base.ok) throw new Error("Missing baseline");
  const calls: {
    kind: string;
    key: string;
    text: string;
    dialogue?: readonly string[];
    images?: readonly string[];
  }[] = [];
  let activeKey = "";
  const providers: StageProviders = {
    llm: async (input) => {
      const prompt = input.messages[0]?.content ?? "";
      calls.push({
        kind: "llm",
        key: activeKey,
        text: prompt,
        ...(input.images === undefined ? {} : { images: input.images.map((one) => one.path) }),
      });
      const value = {
        text:
          options.answer?.(activeKey, input.messages) ??
          (activeKey === "article:body"
            ? "The completed article body."
            : (prompt.split("\n")[0] ?? "")),
        finishReason: "stop" as const,
        usage: { inputTokens: 1, outputTokens: 2 },
      };
      const issue = input.check?.(value);
      if (issue !== undefined) throw new Error(issue);
      return {
        ok: true,
        value,
      };
    },
    tts: async (input, observe) => {
      const bytes = narrationBytes();
      observe?.({ type: "start" });
      observe?.({ type: "chunk", bytes });
      observe?.({ type: "complete" });
      calls.push({
        kind: "tts",
        key: activeKey,
        text: input.text,
        ...(input.dialogue === undefined
          ? {}
          : { dialogue: input.dialogue.map((line) => line.text) }),
      });
      return { ok: true, value: { bytes, container: "mp3" } };
    },
    image: async () => {
      throw new Error("Unexpected image request");
    },
    forPiece: (id) => {
      const row = deps.db.prepare("SELECT work_key FROM revision_work_pieces WHERE id=?").get(id);
      activeKey = String(row?.work_key);
      return providers;
    },
  };
  const view = (): RevisionView => {
    const id = currentRevisionId(deps.db, h.projectId);
    const current = id === undefined ? undefined : getRevisionView(deps, h.projectId, id);
    if (current === undefined) throw new Error("Missing current revision");
    return current;
  };
  const pump = async (limit?: number): Promise<void> => {
    for (let pass = 0; pass < (limit ?? 100); pass++) {
      materializeAdmittedWork(deps, h.projectId);
      const stage = executionStages(deps, h.projectId).find(
        (row) => row.kind !== "video" && row.state === "pending" && invocationReady(deps, row.work),
      );
      if (stage === undefined) return;
      expect(claimWork(deps.db, stage.work)).toBe(true);
      const context: StageContext = {
        work: stage.work,
        stage,
        signal: new AbortController().signal,
        maySubmit: (id) => maySubmit(deps.db, stage.work, id),
        emit: () => undefined,
      };
      expect(await runRevisionInvocation(deps, context, providers)).toBe("done");
      finishWork(deps.db, stage.work, "done", null);
    }
    if (limit === undefined) throw new Error("Entry fixture did not settle");
  };
  admitInitialRevision(deps, base.view, options.catalogue ?? narrationCatalogue);
  return { ...h, deps, count, calls, view, pump };
}
