import { runFfmpeg } from "../video/ffmpeg.js";
import type { FfmpegRun } from "./loudnorm.js";

// What an ffmpeg analysis filter prints about a file (its loudness, its silences): the file is
// read through the filter and nothing is written.
export async function filterReport(
  run: FfmpegRun,
  file: string,
  filter: string,
  level: "info" | "verbose",
): Promise<string> {
  let report = "";
  await runFfmpeg({
    bin: run.bin,
    args: [
      "-hide_banner",
      "-nostdin",
      "-loglevel",
      level,
      "-nostats",
      "-i",
      file,
      "-af",
      filter,
      "-f",
      "null",
      "-",
    ],
    signal: run.signal,
    log: run.log,
    onProgress: (): void => {},
    onStderr: (text) => {
      report += text;
    },
  });
  return report;
}
