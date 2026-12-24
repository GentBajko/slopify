import type { DatabaseSync } from "node:sqlite";
import type { Catalogue } from "./catalog/schema.js";
import type { Hub } from "./edge/events/hub.js";
import type { AppDeps } from "./edge/http/app.js";
import type { Clock } from "./kernel/clock.js";
import { localTimeZone } from "./kernel/clock.js";
import type { Ids } from "./kernel/ids.js";
import type { Log } from "./kernel/log.js";
import type { Paths } from "./kernel/paths.js";
import { type StandaloneDeps, standaloneImage } from "./kernel/runner/standalone.js";
import { dailySampleBudget } from "./slices/designs/budget.js";
import { designCheckContext } from "./slices/designs/check-context.js";
import { contextChecks, sampleCheck } from "./slices/designs/gate.js";
import { runPdfWorker } from "./slices/designs/pdf-runner.js";
import { createDesignRenderer } from "./slices/designs/render.js";
import { createDesignRunner } from "./slices/designs/runner.js";
import { createDesignSamples, type DesignSamples } from "./slices/designs/sample.js";
import type { DesignDeps } from "./slices/designs/service.js";
import type { TemplateMakeDeps } from "./slices/designs/template-make.js";
import { resolveFont } from "./slices/fonts/index.js";
import type { RebuildDeps } from "./slices/rebuild/service.js";
import { refreshDesignSchedules } from "./slices/schedules/next-run.js";
import { readStudioSettings } from "./slices/template-studio/budget.js";
import type { runFfmpegAt } from "./slices/video/ffmpeg.js";
// Library → Designs as the server runs it: the pieces, their pictures, the drawing and the
// template editor's samples.
export function wireDesigns(deps: {
  readonly db: DatabaseSync;
  readonly paths: Paths;
  readonly clock: Clock;
  readonly ids: Ids;
  readonly log: Log;
  readonly ffmpeg: string;
  readonly runFfmpeg: ReturnType<typeof runFfmpegAt>;
  readonly standalone: StandaloneDeps;
  readonly catalogue: () => Catalogue;
  readonly statuses: RebuildDeps["providers"];
  readonly emit: Hub["emitGlobal"];
}): {
  // What a design schedule makes its pieces with.
  readonly make: TemplateMakeDeps;
  readonly routes: Required<Pick<AppDeps, "designs" | "designTemplates">>;
  // Settles once no picture call is still out.
  readonly idle: () => Promise<void>;
} {
  const { db, paths, clock, ids, log, ffmpeg, runFfmpeg, standalone, catalogue, statuses } = deps;
  // Library → Designs: paid pictures through the attempt wrapper, metered on the design;
  // drawing in a child ffmpeg and PDFs in a forked worker, never on this thread.
  // The template editor's samples hear when a sample's picture lands, to start the next.
  let designSamples: DesignSamples | undefined;
  const designService: DesignDeps = {
    db,
    clock,
    ids,
    paths,
    log,
    emit: (event) => {
      deps.emit(event);
      if (event.type === "design.changed") designSamples?.designChanged(event.designId);
    },
  };
  const designRenderer = createDesignRenderer({
    db,
    paths,
    log,
    clock,
    ffmpeg,
    runFfmpeg,
    font: (fontId) => resolveFont(paths, fontId),
    pdf: (job, signal) => runPdfWorker(job, signal),
  });
  const designRunner = createDesignRunner({
    ...designService,
    catalogue,
    generate: ({ designId, ...call }) =>
      standaloneImage(standalone, { ...call, owner: { kind: "design", id: designId } }),
    shrink: (bytes) => designRenderer.shrink(bytes, AbortSignal.timeout(120_000)),
  });
  designRunner.recover();
  const make: TemplateMakeDeps = {
    service: designService,
    runner: designRunner,
    catalogue,
  };
  designSamples = createDesignSamples({
    service: designService,
    runner: designRunner,
    catalogue,
    budget: () => dailySampleBudget(db, log),
    plans: () => readStudioSettings(db).samplesUsePlans,
    timeZone: () => localTimeZone(),
  });
  designSamples.recover();
  const designChecks = designCheckContext({
    resolveFont: (fontId) => resolveFont(paths, fontId),
    providers: statuses,
  });
  return {
    make,
    routes: {
      designs: { service: designService, runner: designRunner, renderer: designRenderer },
      designTemplates: {
        service: designService,
        runner: designRunner,
        catalogue,
        checks: async (templateId, doc, version) => [
          ...(await contextChecks(doc, templateId, designChecks)),
          sampleCheck(db, templateId, version),
        ],
        samples: designSamples,
        templateChanged: (templateId) => {
          refreshDesignSchedules(db, templateId, clock.now());
        },
      },
    },
    idle: () => designRunner.idle(),
  };
}
