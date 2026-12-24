import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Hub } from "./edge/events/hub.js";
import type { AppDeps } from "./edge/http/app.js";
import type { Log } from "./kernel/log.js";
import type { Paths } from "./kernel/paths.js";
import type { DraftStartDeps } from "./slices/play-drafts/model.js";
import type { RebuildDeps } from "./slices/rebuild/service.js";
import { readSettings } from "./slices/settings/playback.js";
import { previewPictures } from "./slices/style-preview/images.js";
import { bundledSampleAssets } from "./slices/style-preview/narration.js";
import { ffmpegStylePreview } from "./slices/style-preview/render.js";
import { createStylePreviews, stylePreviewDir } from "./slices/style-preview/service.js";
import { makeBakeoff } from "./slices/template-studio/bakeoff-make.js";
import { createDocumentSamples } from "./slices/template-studio/document-sample.js";
import { createFreeSamples } from "./slices/template-studio/free.js";
import { createLoudnessSamples } from "./slices/template-studio/loudness.js";
import { sampleMaker } from "./slices/template-studio/make.js";
import { makePaidSample } from "./slices/template-studio/paid.js";
import { createSampleRunner } from "./slices/template-studio/runner.js";
import { storedUnknownAcks } from "./slices/template-studio/save.js";
import { createPriceCache } from "./slices/template-studio/service.js";
import type { createNvencProbe } from "./slices/video/encoder-probe.js";
import { renderMachine } from "./slices/video/encoding.js";
import type { runFfmpegAt } from "./slices/video/ffmpeg.js";
// Edit template's samples as the server makes them: the free ones drawn here, and the paid ones
// on a hidden project, one job at a time in the background.
export function wireTemplateSamples(deps: {
  readonly db: DatabaseSync;
  readonly paths: Paths;
  readonly log: Log;
  readonly ffmpeg: string;
  readonly nvenc: ReturnType<typeof createNvencProbe>;
  readonly renderPriority: Parameters<typeof runFfmpegAt>[0];
  readonly start: DraftStartDeps;
  readonly rebuild: RebuildDeps;
  readonly emit: Hub["emitGlobal"];
}): {
  readonly routes: Required<Pick<AppDeps, "stylePreviews" | "templateStudio">>;
  // Stops a sample being made; its job is queued again at the next start.
  readonly stop: () => Promise<void>;
} {
  const { db, paths, log, ffmpeg, nvenc, renderPriority, start, rebuild, emit } = deps;
  // Library → Templates → Open studio: its free samples, made one job at a time in the
  // background (`slices/template-studio/runner.ts`).
  const stylePreviews = createStylePreviews({
    dir: stylePreviewDir(paths.dataDir),
    render: ffmpegStylePreview({
      ffmpeg,
      paths,
      log,
      dir: stylePreviewDir(paths.dataDir),
      // Encoded and prioritised as this computer's videos are (`slices/video/encoding.ts`).
      machine: async () =>
        (await renderMachine({ settings: readSettings({ db: db, log }), nvenc, log })).machine,
    }),
    pictures: previewPictures({ db, paths }),
    log,
  });
  const studioCache = join(paths.dataDir, "cache", "template-studio");
  const loudnessSamples = createLoudnessSamples({
    ffmpeg,
    dir: join(studioCache, "loudness"),
    source: bundledSampleAssets().narration,
    log,
    priority: renderPriority,
  });
  const documentSamples = createDocumentSamples({ dir: join(studioCache, "document") });
  const freeSamples = createFreeSamples({
    stylePreviews,
    loudness: loudnessSamples,
    documents: documentSamples,
    loudnessDefault: () => readSettings({ db: db, log }).loudness,
  });
  const studioPrices = createPriceCache();
  // The unknown prices accepted on Save, shared by the studio's routes and its sample loop,
  // and kept across restarts.
  const studioAcks = storedUnknownAcks(db);
  const sampleChanged = (templateId: string): void => emit({ type: "template.sample", templateId });
  const sampleRunner = createSampleRunner({
    db,
    log,
    changed: sampleChanged,
    make: sampleMaker({
      db,
      free: freeSamples,
      prices: studioPrices,
      review: start,
      changed: sampleChanged,
      // Paid samples run on their hidden project through the same engine as every project.
      paid: (job, signal) => makePaidSample({ start, rebuild, acks: studioAcks }, job, signal),
      // Compare models: copies of the sample, made one bake-off at a time on the same loop.
      bakeoff: (job, signal) => makeBakeoff({ start, rebuild }, job, signal),
    }),
  });
  sampleRunner.start();
  return {
    routes: {
      stylePreviews,
      templateStudio: {
        free: freeSamples,
        prices: studioPrices,
        wake: sampleRunner.wake,
        acks: studioAcks,
        loudnessSource: loudnessSamples.source,
        loudnessFile: loudnessSamples.file,
        documentFile: documentSamples.file,
      },
    },
    stop: () => sampleRunner.stop(),
  };
}
