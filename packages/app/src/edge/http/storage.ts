import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { projectExists } from "../../slices/admission/repo.js";
import { isSampleProject } from "../../slices/onboarding/sample.js";
import {
  BackupBusyError,
  type BackupDeps,
  planBackup,
  streamBackup,
} from "../../slices/storage/backup-export.js";
import { BackupImportRefused, importBackup } from "../../slices/storage/backup-import.js";
import { importPortable, portableMaxArchiveBytes } from "../../slices/storage/portable.js";
import { reconcileStorage } from "../../slices/storage/reconcile.js";
import {
  cleanUpAll,
  deleteAllOldVersions,
  deleteOldVersions,
  keepOutputsOnly,
  projectStorage,
} from "../../slices/storage/trim.js";
import { createStorageScan } from "../../slices/storage/usage-worker.js";
import { sampleOwner } from "../../slices/template-studio/repo.js";
import type { AppDeps } from "./app.js";
import { idParam } from "./ids.js";
import { onInvalid, type ProblemInit, problem } from "./problem.js";

const exportFailed =
  "Slopify could not create the backup. Check there is free disk space and try again; if it keeps failing, use Download diagnostics in Settings and report it.";

export function storageRoutes(deps: AppDeps) {
  const scan = createStorageScan({
    db: deps.db,
    paths: deps.paths,
    hasInflight: deps.runner.hasInflight,
  });
  const backup = (): BackupDeps => ({
    db: deps.db,
    paths: deps.paths,
    clock: deps.clock,
    ids: deps.ids,
    appVersion: deps.version,
    hasInflight: deps.runner.hasInflight,
  });
  // A template's studio sample keeps its files for the studio's bake-offs and resamples, and a
  // bundled sample is read-only.
  const studioSample = (id: string): ProblemInit | undefined => {
    if (isSampleProject(deps.db, id))
      return {
        status: 409,
        detail:
          "This is a sample project, which is read-only and keeps all its files. To free its space, delete it in Projects; Restore samples in Settings → Backup & storage brings it back.",
        extensions: { reason: "sample-read-only" },
      };
    const owner = sampleOwner(deps.db, id);
    return owner === undefined
      ? undefined
      : {
          status: 409,
          detail: `This is the sample project of the template ${owner.name}, kept with its files so Edit template can make its samples again without paying twice. Change it in Edit template instead: Templates → ${owner.name} → Edit template.`,
          extensions: { reason: "template-sample" },
        };
  };
  return (
    new Hono()
      .get("/", async (c) => c.json(await scan()))
      // One project's split between outputs and working files, and what Keep outputs only
      // would free now: the project page offers it once the project has finished.
      .get("/projects/:id", zValidator("param", idParam, onInvalid), (c) => {
        const id = c.req.valid("param").id;
        if (!projectExists(deps.db, id))
          return problem(c, {
            status: 404,
            detail: "This project no longer exists. Go back to Projects to pick another.",
          });
        c.header("Cache-Control", "no-store");
        return c.json(
          projectStorage(
            { db: deps.db, paths: deps.paths, hasInflight: deps.runner.hasInflight },
            id,
          ),
        );
      })
      // Keep outputs only: a finished project drops its working files (`slices/storage/trim.ts`).
      .post("/projects/:id/keep-outputs", zValidator("param", idParam, onInvalid), (c) => {
        const refused = studioSample(c.req.valid("param").id);
        if (refused !== undefined) return problem(c, refused);
        const result = keepOutputsOnly(
          { db: deps.db, paths: deps.paths, hasInflight: deps.runner.hasInflight },
          c.req.valid("param").id,
        );
        if (result.ok) return c.json(result);
        return result.reason === "no-project"
          ? problem(c, {
              status: 404,
              detail:
                "This project no longer exists. Reload Settings → Backup & storage to see the current list.",
            })
          : problem(c, {
              status: 409,
              detail:
                "Only a finished project can drop its working files, and this one is running, waiting or has unfinished steps. Let it finish (or cancel it on its project page), then drop the working files again from the project page or Settings → Backup & storage.",
            });
      })
      // Delete old versions: one project's History files (`slices/storage/trim.ts`).
      .post("/projects/:id/old-versions/delete", zValidator("param", idParam, onInvalid), (c) => {
        const refused = studioSample(c.req.valid("param").id);
        if (refused !== undefined) return problem(c, refused);
        const result = deleteOldVersions(
          { db: deps.db, paths: deps.paths, hasInflight: deps.runner.hasInflight },
          c.req.valid("param").id,
        );
        if (result.ok) return c.json(result);
        return result.reason === "no-project"
          ? problem(c, {
              status: 404,
              detail:
                "This project no longer exists. Reload Settings → Backup & storage to see the current list.",
            })
          : problem(c, {
              status: 409,
              detail:
                "This project is running or has steps waiting to run, and its files stay where they are until then. Let it finish, or cancel its run on its project page, then press Delete old versions again.",
            });
      })
      // Every project's old versions; ones that are running are left for later.
      .post("/old-versions/delete", (c) =>
        c.json(
          deleteAllOldVersions({
            db: deps.db,
            paths: deps.paths,
            hasInflight: deps.runner.hasInflight,
          }),
        ),
      )
      // Clean up: old versions everywhere and working files of every finished project.
      .post("/cleanup", (c) =>
        c.json(
          cleanUpAll({ db: deps.db, paths: deps.paths, hasInflight: deps.runner.hasInflight }),
        ),
      )
      // What Export everything would write, asked before the download starts: a download
      // link cannot show a refusal, the browser would save it as the file.
      .get("/export/summary", (c) => {
        try {
          const plan = planBackup(backup());
          return c.json({
            ready: true as const,
            projects: plan.manifest.projects.length,
            files: plan.manifest.files,
            bytes: plan.archiveBytes,
          });
        } catch (error) {
          if (error instanceof BackupBusyError)
            return c.json({ ready: false as const, detail: error.message, busy: error.projects });
          deps.log.write("error", "storage.export", { detail: String(error) });
          return problem(c, { status: 500, detail: exportFailed });
        }
      })
      .get("/export", (c) => {
        let plan: ReturnType<typeof planBackup>;
        try {
          plan = planBackup(backup());
        } catch (error) {
          if (error instanceof BackupBusyError)
            return problem(c, { status: 409, detail: error.message });
          deps.log.write("error", "storage.export", { detail: String(error) });
          return problem(c, { status: 500, detail: exportFailed });
        }
        // Pulled one chunk at a time, so a slow download reads files no faster than it sends.
        const chunks = streamBackup(plan);
        const body = new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const next = await chunks.next();
              if (next.done === true) controller.close();
              else controller.enqueue(next.value);
            } catch (error) {
              deps.log.write("error", "storage.export", { detail: String(error) });
              controller.error(error);
            }
          },
          async cancel() {
            await chunks.return(undefined);
          },
        });
        return c.body(body, 200, {
          "content-type": "application/x-tar",
          "content-length": String(plan.archiveBytes),
          "content-disposition": `attachment; filename="${plan.fileName}"`,
        });
      })
      .put("/import", async (c) => {
        const contentType = c.req.header("content-type") ?? "";
        if (contentType.includes("application/x-tar")) return importFull(c.req.raw);
        if (!contentType.includes("application/zip"))
          return problem(c, {
            status: 415,
            detail:
              "Choose a Slopify backup file: a .tar made with Export everything, or an older .zip made with Export backup, both in Settings → Backup & storage.",
          });
        const upload = await readPortableUpload(c.req.raw);
        if (!upload.ok)
          return problem(c, {
            status: 413,
            detail:
              "This backup file is empty or larger than 100 MB. Choose a Slopify backup file under 100 MB.",
          });
        try {
          const imported = importPortable(
            {
              db: deps.db,
              paths: deps.paths,
              ids: deps.ids,
              now: () => deps.clock.now().toISOString(),
            },
            upload.bytes,
          );
          return c.json(imported);
        } catch {
          return problem(c, {
            status: 400,
            detail:
              "This file is not a complete Slopify backup; it may be damaged or a different kind of ZIP. Choose a backup made with Backup & storage in Settings.",
          });
        }

        async function importFull(request: Request): Promise<Response> {
          if (request.body === null)
            return problem(c, {
              status: 400,
              detail:
                "The backup file arrived empty. Choose the .tar made with Export everything and import it again.",
            });
          const reader = request.body.getReader();
          try {
            return c.json(await importBackup(backup(), chunksOf(reader)));
          } catch (error) {
            if (error instanceof BackupImportRefused)
              return problem(c, {
                status: error.status,
                detail: error.message,
              });
            deps.log.write("error", "storage.import", { detail: String(error) });
            return problem(c, {
              status: 500,
              detail:
                "The backup wasn't imported and nothing in this install changed. Try again; if it keeps failing, use Download diagnostics in Settings and report it.",
            });
          } finally {
            // A refusal mid-upload stops reading the rest of a file that may be gigabytes.
            await reader.cancel().catch(() => undefined);
          }
        }
      })
      .post("/cleanup", (c) => c.json(reconcileStorage(deps.db, deps.paths)))
  );
}

async function* chunksOf(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): AsyncGenerator<Uint8Array> {
  while (true) {
    const next = await reader.read();
    if (next.done) return;
    yield next.value;
  }
}

async function readPortableUpload(
  request: Request,
): Promise<{ readonly ok: true; readonly bytes: Uint8Array } | { readonly ok: false }> {
  const declared = request.headers.get("content-length");
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > portableMaxArchiveBytes) {
    try {
      await request.body?.cancel();
    } catch {
      // The request is already rejected; cancellation only releases transport resources sooner.
    }
    return { ok: false };
  }
  if (request.body === null) return { ok: false };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      if (next.value.byteLength > portableMaxArchiveBytes - total) {
        try {
          await reader.cancel();
        } catch {
          // The response is already decided; an upload transport failing cancellation is harmless.
        }
        return { ok: false };
      }
      total += next.value.byteLength;
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  if (total === 0) return { ok: false };
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes };
}
