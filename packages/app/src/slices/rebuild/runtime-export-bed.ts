import { editSettings } from "../../kernel/ports/settings-places.js";
import type { StageContext } from "../../kernel/runner/index.js";
import type { RevisionView } from "../revisions/model.js";
import { usesAmbientBed } from "../video/ambient-bed.js";
import type { PlanBed } from "../video/plan.js";
import type { ExportExecutionDeps } from "./runtime-export.js";
import { ownAudio } from "./runtime-own-audio.js";

// The long video's ambient bed as the plan takes it (`video/ambient-bed.ts`), or undefined for
// none. The user's own file is checked readable before the render, so a bad file is named as
// the ambient sound rather than as a failed render.
export async function exportBed(
  deps: ExportExecutionDeps,
  context: StageContext,
  view: RevisionView,
): Promise<PlanBed | undefined> {
  const config = view.revision.config;
  const bed = config.ambientBed;
  if (bed === undefined || !usesAmbientBed(config)) return undefined;
  const settings = {
    levelDb: bed.levelDb,
    fadeInSeconds: bed.fadeInSeconds,
    tailSeconds: bed.tailSeconds,
  };
  if (bed.source !== "upload")
    return { source: { kind: "noise", preset: bed.source }, ...settings };
  const fix = `Choose another file under Ambient sound in ${editSettings.sound}, or pick Rain, Fireplace or Wind there instead.`;
  const name = "The ambient sound's audio file";
  const path = await ownAudio(deps, context, view.revision.content.ambientBed, {
    name,
    file: name,
    fix,
  });
  return { source: { kind: "file", path }, ...settings };
}
