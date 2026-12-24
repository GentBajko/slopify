import { expect, it, vi } from "vitest";
import { paced } from "./paced.js";

it("rests a hundred times as long as the work took, so slow work stays rare", () => {
  let now = 0;
  let takes = 3000;
  const work = vi.fn(() => {
    now += takes;
  });
  const tick = paced(work, () => now);
  tick();
  expect(work).toHaveBeenCalledTimes(1);
  now += 299_999;
  tick();
  expect(work).toHaveBeenCalledTimes(1);
  now += 1;
  takes = 1;
  tick();
  expect(work).toHaveBeenCalledTimes(2);
  // Quick work runs on every tick of its timer.
  now += 5000;
  tick();
  expect(work).toHaveBeenCalledTimes(3);
});

it("rests after work that failed too", () => {
  let now = 0;
  const work = vi.fn(() => {
    now += 1000;
    throw new Error("disk");
  });
  const tick = paced(work, () => now);
  expect(tick).toThrow("disk");
  tick();
  expect(work).toHaveBeenCalledTimes(1);
});
