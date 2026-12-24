import { afterAll, beforeAll, onTestFinished } from "vitest";
import { frameSizes } from "./frame-size.js";

// Renders at a sixth of the size on each side. A test that renders for real is after the
// filters, the timing and the files, and full-size frames only make it slower. Other test
// files run in the same process, so the sizes are put back.
const sizes = Object.values(frameSizes);
const full = sizes.map((size) => ({ ...size }));
const scale = (by: number): void => {
  sizes.forEach((size, at) => {
    const from = full[at];
    if (from !== undefined)
      Object.assign(size, { width: from.width / by, height: from.height / by });
  });
};

// For every test of the file that calls it.
export function smallFrames(): void {
  beforeAll(() => scale(6));
  afterAll(() => scale(1));
}

// For the one test that is running.
export function smallFramesHere(): void {
  scale(6);
  onTestFinished(() => scale(1));
}
