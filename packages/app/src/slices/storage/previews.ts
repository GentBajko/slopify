import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rename, rm, stat, utimes } from "node:fs/promises";
import { join } from "node:path";
import type { Log } from "../../kernel/log.js";
import type { Paths } from "../../kernel/paths.js";
import type { RenderRun } from "../video/ffmpeg.js";

// Small copies of pictures for the grids that show dozens at once: a slideshow picture is a PNG
// of about 4 MB shown 300 pixels wide. The first time a grid asks for one it is shown the
// original, at once, while the copy is made for the next time: on a busy computer a grid's worth of
// copies takes longer than sending the pictures. They are made in a child ffmpeg off the server's
// thread and kept in the cache folder, apart from the originals, the exports and the backups. Full
// size and every download still answer with the original.

// Raised when the copy changes, so every kept one is made again.
const previewVersion = 1;
// Twice a grid tile's width, for a dense screen.
const previewWidth = 640;
// How many are made at once, so a grid's first showing leaves the machine to the runs.
const atOnce = 2;
// What the kept copies may take before the least recently shown go, looked at once per this many
// new ones.
const keptBytes = 512 * 1024 * 1024;
const sweepEvery = 200;

const previewsDir = (paths: Pick<Paths, "dataDir">): string =>
  join(paths.dataDir, "cache", "previews");

export interface Preview {
  readonly path: string;
  readonly bytes: number;
}

export interface Previews {
  // The small copy of a picture, or undefined while there is none: the original is shown then,
  // and the copy is made meanwhile.
  readonly of: (projectId: string, source: string) => Promise<Preview | undefined>;
}

export interface PreviewDeps {
  readonly paths: Pick<Paths, "dataDir">;
  readonly ffmpeg: string;
  readonly runFfmpeg: (run: RenderRun) => Promise<void>;
  readonly log: Log;
  readonly keptBytes?: number;
}

export function previewArgs(source: string, output: string): string[] {
  return [
    ...["-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-threads", "1", "-i", source],
    ...["-frames:v", "1", "-vf", `scale='min(${String(previewWidth)},iw)':-2:flags=lanczos`],
    ...["-c:v", "libwebp", "-quality", "80", "-compression_level", "2", output],
  ];
}

export function createPreviews(deps: PreviewDeps): Previews {
  const root = previewsDir(deps.paths);
  const making = new Set<string>();
  const free = slots(atOnce);
  let made = 0;

  const make = async (dir: string, source: string, target: string): Promise<void> => {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const work = await mkdtemp(join(dir, ".work-"));
    try {
      await deps.runFfmpeg({
        bin: deps.ffmpeg,
        cwd: work,
        args: previewArgs(source, "out.webp"),
        signal: AbortSignal.timeout(30_000),
        log: deps.log,
        onProgress: () => undefined,
      });
      await rename(join(work, "out.webp"), target);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
    made += 1;
    if (made % sweepEvery === 1) await sweep(root, deps.keptBytes ?? keptBytes);
  };

  return {
    of: async (projectId, source) => {
      const original = await stat(source).catch(() => undefined);
      if (original === undefined || !original.isFile()) return undefined;
      const key = createHash("sha256")
        .update(JSON.stringify([previewVersion, source, original.size, original.mtimeMs]))
        .digest("hex")
        .slice(0, 32);
      const dir = join(root, projectId);
      const target = join(dir, `${key}.webp`);
      const kept = await sizeOf(target);
      if (kept !== undefined) {
        // Its last showing, for the sweep.
        const now = new Date();
        await utimes(target, now, now).catch(() => undefined);
        return { path: target, bytes: kept };
      }
      if (!making.has(target)) {
        making.add(target);
        void free(() => make(dir, source, target))
          .catch((error: unknown) => {
            deps.log.write("warn", "storage.preview", {
              projectId,
              detail: error instanceof Error ? error.message : String(error),
            });
          })
          .finally(() => making.delete(target));
      }
      return undefined;
    },
  };
}

// A project's small copies, removed with the project.
export function dropPreviews(paths: Pick<Paths, "dataDir">, projectId: string): void {
  rmSync(join(previewsDir(paths), projectId), { recursive: true, force: true });
}

async function sizeOf(path: string): Promise<number | undefined> {
  const found = await stat(path).catch(() => undefined);
  return found?.isFile() === true && found.size > 0 ? found.size : undefined;
}

function slots(count: number): <T>(work: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async (work) => {
    if (running >= count) await new Promise<void>((resolve) => waiting.push(resolve));
    else running += 1;
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next === undefined) running -= 1;
      else next();
    }
  };
}

// Drops the least recently shown until the rest fit.
async function sweep(root: string, limit: number): Promise<void> {
  const files: { path: string; bytes: number; shown: number }[] = [];
  for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".webp")) continue;
    const path = join(entry.parentPath, entry.name);
    const found = await stat(path).catch(() => undefined);
    if (found !== undefined) files.push({ path, bytes: found.size, shown: found.mtimeMs });
  }
  let total = files.reduce((sum, file) => sum + file.bytes, 0);
  for (const file of files.toSorted((left, right) => left.shown - right.shown)) {
    if (total <= limit) return;
    await rm(file.path, { force: true });
    total -= file.bytes;
  }
}
