import { existsSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { RenderRun } from "../video/ffmpeg.js";
import { createPreviews, dropPreviews, previewArgs } from "./previews.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(options: { readonly fail?: boolean } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "slopify-previews-"));
  dirs.push(dataDir);
  const runs: RenderRun[] = [];
  const logged: string[] = [];
  let running = 0;
  let most = 0;
  const previews = createPreviews({
    paths: { dataDir },
    ffmpeg: "ffmpeg",
    log: { write: (_level, event) => logged.push(event) },
    runFfmpeg: async (run) => {
      runs.push(run);
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      if (options.fail === true) throw new Error("boom");
      writeFileSync(join(run.cwd ?? "", "out.webp"), "small");
    },
  });
  const picture = (name: string): string => {
    const path = join(dataDir, name);
    writeFileSync(path, `the picture ${name}`);
    return path;
  };
  return { dataDir, previews, runs, logged, picture, most: () => most };
}

it("never makes a picture larger than it is", () => {
  expect(previewArgs("in.png", "out.webp").join(" ")).toContain("scale='min(640,iw)':-2");
});

it("shows the original at first, makes one copy however many ask, and again when the picture changes", async () => {
  const { previews, runs, picture } = setup();
  const source = picture("a.png");
  expect(await Promise.all([previews.of("p1", source), previews.of("p1", source)])).toEqual([
    undefined,
    undefined,
  ]);
  const first = await vi.waitFor(async () => {
    const kept = await previews.of("p1", source);
    expect(kept?.bytes).toBe(5);
    return kept;
  });
  expect(runs).toHaveLength(1);
  writeFileSync(source, "another picture altogether");
  utimesSync(source, new Date(), new Date(Date.now() + 5000));
  await vi.waitFor(async () => {
    const kept = await previews.of("p1", source);
    expect(kept).toBeDefined();
    expect(kept?.path).not.toBe(first?.path);
  });
  expect(runs).toHaveLength(2);
});

it("makes two at a time", async () => {
  const { previews, picture, most, runs } = setup();
  await Promise.all(["a", "b", "c", "d", "e"].map((name) => previews.of("p1", picture(name))));
  await vi.waitFor(() => expect(runs).toHaveLength(5));
  expect(most()).toBe(2);
});

it("leaves the grid its original when no copy can be made, and leaves the original alone", async () => {
  const { previews, picture, logged, dataDir } = setup({ fail: true });
  const source = picture("a.png");
  const before = statSync(source);
  expect(await previews.of("p1", source)).toBeUndefined();
  await vi.waitFor(() => expect(logged).toEqual(["storage.preview"]));
  expect(await previews.of("p1", source)).toBeUndefined();
  expect(statSync(source).mtimeMs).toBe(before.mtimeMs);
  expect(await previews.of("p1", join(dataDir, "gone.png"))).toBeUndefined();
});

it("keeps within its room, and goes with its project", async () => {
  const roomy = setup();
  const source = roomy.picture("a.png");
  const kept = await vi.waitFor(async () => {
    const found = await roomy.previews.of("p1", source);
    expect(found).toBeDefined();
    return found;
  });
  // Another start with less room than one copy takes: its first new copy drops the oldest.
  const tight = createPreviews({
    paths: { dataDir: roomy.dataDir },
    ffmpeg: "ffmpeg",
    log: { write: () => undefined },
    keptBytes: 5,
    runFfmpeg: async (run) => writeFileSync(join(run.cwd ?? "", "out.webp"), "small"),
  });
  utimesSync(kept?.path ?? "", new Date(0), new Date(0));
  await tight.of("p2", roomy.picture("b.png"));
  await vi.waitFor(() => expect(existsSync(kept?.path ?? "")).toBe(false));
  dropPreviews({ dataDir: roomy.dataDir }, "p2");
  expect(existsSync(join(roomy.dataDir, "cache", "previews", "p2"))).toBe(false);
});
