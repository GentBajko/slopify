import type { Format } from "../admission/model.js";

// The picture size of each format, for the video, its shorts and its figure cards.
export const frameSizes: Readonly<Record<Format, { width: number; height: number }>> = {
  "16:9": { width: 1920, height: 1080 },
  "9:16": { width: 1080, height: 1920 },
  "1:1": { width: 1080, height: 1080 },
};
