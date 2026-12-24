import { runFfmpeg } from "../video/ffmpeg.js";
import { filterReport } from "./filter-report.js";
import type { FfmpegRun } from "./loudnorm.js";
import { volumeCommands } from "./volume-commands.js";

// What the two levelling passes (`line-level.ts`, `phrase-level.ts`) ask ffmpeg for: a file's
// loudness readings, and the file again with a gain that changes over time.

export interface Frame {
  readonly t: number;
  readonly momentary: number;
}

// ffmpeg's EBU R128 readings, ten a second, as its verbose log prints them.
export function parseFrames(stderr: string): readonly Frame[] {
  const frames: Frame[] = [];
  for (const match of stderr.matchAll(/t:\s*([0-9.]+)\s+TARGET:[^\n]*?\sM:\s*(-?[0-9.]+)/g))
    frames.push({ t: Number(match[1]), momentary: Number(match[2]) });
  return frames;
}

export async function loudnessFrames(run: FfmpegRun, input: string): Promise<readonly Frame[]> {
  return parseFrames(await filterReport(run, input, "ebur128", "verbose"));
}

// `input` written to `output` (16-bit PCM WAV), each gain set at its time by a timed command to
// the volume filter. `label` names that filter in the graph.
export async function writeWithGains(
  run: FfmpegRun,
  input: string,
  output: string,
  label: string,
  gains: readonly { readonly at: number; readonly gainDb: number }[],
): Promise<void> {
  const commands = volumeCommands(
    gains
      .map(
        (one) =>
          `${Math.max(0, one.at).toFixed(3)} volume@${label} volume ${(10 ** (one.gainDb / 20)).toFixed(5)};`,
      )
      .join("\n"),
  );
  try {
    await runFfmpeg({
      bin: run.bin,
      args: [
        "-hide_banner",
        "-nostdin",
        "-loglevel",
        "error",
        "-nostats",
        "-y",
        "-i",
        input,
        "-af",
        `asendcmd=f=${commands.filterPath},volume@${label}=volume=1:precision=float:eval=frame`,
        "-c:a",
        "pcm_s16le",
        "-f",
        "wav",
        output,
      ],
      signal: run.signal,
      log: run.log,
      onProgress: (): void => {},
    });
  } finally {
    commands.dispose();
  }
}
