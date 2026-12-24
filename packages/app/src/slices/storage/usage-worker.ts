import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { parentPort, Worker, workerData } from "node:worker_threads";
import { errorText } from "../../kernel/errors.js";
import { attachPlaces, attachSamples, type Paths } from "../../kernel/paths.js";
import { sampleProjects } from "../template-studio/repo.js";
import { createPlaces } from "./places.js";
import { type StorageUsage, storageUsage } from "./portable.js";

// Backup & storage's sizes, worked out in a worker thread. They take a look at every file of every
// project and at every saved version: most of a minute on a library of several hundred projects, in which the
// server's own thread would answer no page and move no run on. The worker opens the database for
// itself, to read only.

interface UsageJob {
  readonly paths: Paths;
  // Projects with a step running, which only the server's thread knows.
  readonly inflight: readonly string[];
}

const marker = "slopify-storage-usage";

export interface UsageDeps {
  readonly db: DatabaseSync;
  readonly paths: Paths;
  readonly hasInflight?: ((projectId: string) => boolean) | undefined;
}

// The sizes, asked for by any number of pages at once and worked out once.
export function createStorageScan(deps: UsageDeps): () => Promise<StorageUsage> {
  const compiled = new URL("./usage-worker.js", import.meta.url);
  let running: Promise<StorageUsage> | undefined;
  return () => {
    // Run from its source (the tests), there is no compiled file for a worker to load.
    if (!existsSync(fileURLToPath(compiled))) return Promise.resolve(storageUsage(deps));
    running ??= scanInWorker(compiled, deps).finally(() => {
      running = undefined;
    });
    return running;
  };
}

function scanInWorker(file: URL, deps: UsageDeps): Promise<StorageUsage> {
  const { places: _places, samples: _samples, ...paths } = deps.paths;
  const job: UsageJob = {
    paths,
    inflight: deps.db
      .prepare("SELECT id FROM projects")
      .all()
      .map((row) => String(row.id))
      .filter((id) => deps.hasInflight?.(id) === true),
  };
  return new Promise((resolve, reject) => {
    const worker = new Worker(file, { workerData: { [marker]: true, ...job } });
    worker.on("message", (message: { readonly usage?: StorageUsage; readonly error?: string }) => {
      if (message.usage !== undefined) resolve(message.usage);
      else reject(new Error(message.error ?? "the storage worker failed"));
    });
    worker.on("error", (error: unknown) => {
      reject(error instanceof Error ? error : new Error(String(error)));
    });
    // Too late to matter once it has answered.
    worker.on("exit", (code) => {
      reject(new Error(`the storage worker stopped (exit code ${String(code)})`));
    });
  });
}

export function scanStorage(job: UsageJob): StorageUsage {
  const db = new DatabaseSync(job.paths.db, { readOnly: true, timeout: 5000 });
  try {
    const paths = { ...job.paths };
    attachPlaces(paths, createPlaces(db));
    attachSamples(paths, sampleProjects(db, paths.dataDir));
    const inflight = new Set(job.inflight);
    return storageUsage({ db, paths, hasInflight: (id) => inflight.has(id) });
  } finally {
    db.close();
  }
}

const port = parentPort;
if (
  port !== null &&
  typeof workerData === "object" &&
  workerData !== null &&
  (workerData as Record<string, unknown>)[marker] === true
) {
  try {
    port.postMessage({ usage: scanStorage(workerData as UsageJob) });
  } catch (error) {
    port.postMessage({ error: errorText(error) });
  }
}
