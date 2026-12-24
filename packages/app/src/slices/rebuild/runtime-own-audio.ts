import { errorText } from "../../kernel/errors.js";
import type { StageContext } from "../../kernel/runner/index.js";
import { assetPathOrUndefined } from "../revisions/mutation-assets.js";
import { outputPath } from "../storage/layout.js";
import { probeDurationMs } from "../video/ffmpeg.js";
import type { ExportExecutionDeps } from "./runtime-export.js";

// The path of an audio file the user added, checked readable before a render needs it, so a bad
// file is named for what it is (`name`, and `file` for the file itself) and not as a failed render.
export async function ownAudio(
  deps: ExportExecutionDeps,
  context: StageContext,
  assetId: string | undefined,
  said: { readonly name: string; readonly file: string; readonly fix: string },
): Promise<string> {
  const { projectId } = context.work;
  const saved = assetId === undefined ? undefined : assetPathOrUndefined(deps, projectId, assetId);
  if (saved === undefined) throw new Error(`${said.file} is no longer in the project. ${said.fix}`);
  const path = outputPath(deps.paths, projectId, saved);
  let durationMs: number;
  try {
    durationMs = await probeDurationMs(deps.ffmpeg, path, context.signal, deps.log);
  } catch (error) {
    context.signal.throwIfAborted();
    throw new Error(`${said.name} couldn't be read as audio (${errorText(error)}). ${said.fix}`);
  }
  if (durationMs <= 0) throw new Error(`${said.file} holds no sound. ${said.fix}`);
  return path;
}
