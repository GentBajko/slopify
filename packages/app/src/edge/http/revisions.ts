import { zValidator } from "@hono/zod-validator";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { projectExists } from "../../slices/admission/repo.js";
import type { FieldError } from "../../slices/admission/rules.js";
import { agentActionsOf } from "../../slices/agents/repo.js";
import { previewRebuildSchema, startRebuildSchema } from "../../slices/rebuild/model.js";
import { narrationChunkOrder } from "../../slices/rebuild/runtime-narration-text.js";
import { previewRebuild, startRebuild } from "../../slices/rebuild/service.js";
import { earlierPicture } from "../../slices/revisions/earlier-picture.js";
import { ensureBaseline, restoreRevision, saveRevision } from "../../slices/revisions/index.js";
import { currentRevisionId, listRevisionHistory } from "../../slices/revisions/repo.js";
import { restoreRevisionSchema, saveRevisionSchema } from "../../slices/revisions/schema.js";
import { getRevisionView, pageView } from "../../slices/revisions/view.js";
import type { AppDeps } from "./app.js";
import { idParam, idString } from "./ids.js";
import { onInvalid, problem } from "./problem.js";
import { refusal } from "./refusal.js";

const id = idString;
const projectParam = idParam;
const revisionParam = projectParam.extend({ revisionId: id });
export const saveBody = saveRevisionSchema.extend({ idempotencyKey: z.uuid() });
export const restoreBody = restoreRevisionSchema.extend({ idempotencyKey: z.uuid() });
const statuses = {
  "no-project": 404,
  "no-revision": 404,
  conflict: 409,
  "idempotency-conflict": 409,
  "invalid-edit": 400,
  "stale-preview": 409,
  "invalid-selection": 400,
  "review-required": 409,
  "cost-ack-required": 409,
  readiness: 409,
} as const;
const details: Readonly<Record<keyof typeof statuses, string>> = {
  "no-project": "This project no longer exists. Go back to Projects to pick another.",
  "no-revision":
    "This saved version of the project no longer exists. Reload the page, then try again.",
  conflict:
    "This project changed while you were editing. Reload the page to see the latest, then make your change again.",
  "idempotency-conflict":
    "This change was already sent with different details. Reload the page, then try again.",
  "invalid-edit": "Some of your changes are not valid. Fix the highlighted fields and save again.",
  "stale-preview":
    "What needs rebuilding changed since you opened this review. Cancel it and open Choose what to make again (in the project's More menu) again to see the latest.",
  "invalid-selection":
    "Some of the outputs you picked can no longer be rebuilt. Reload the page and choose again.",
  "review-required":
    "This touches content you supplied yourself. Tick “Keep the provided content” for each item in the review, then press the button that makes them again.",
  "cost-ack-required":
    "Some prices aren't known in advance. Tick “Start even though …” in the review, then press the button that makes them again.",
  readiness: "This can't start yet. Fix the items listed, then try again.",
};
function refused(
  c: Context,
  deps: AppDeps,
  projectId: string,
  value: {
    readonly reason: keyof typeof statuses;
    readonly fields?: readonly FieldError[] | undefined;
  },
): Response {
  return refusal(c, value.reason, {
    statuses,
    otherwise: 409,
    detail: details[value.reason],
    extensions: {
      currentRevisionId: currentRevisionId(deps.db, projectId) ?? null,
      fields: value.fields ?? [],
    },
  });
}
function unavailable(c: Context): Response {
  return problem(c, {
    status: 503,
    detail:
      "Rebuilding is not ready yet because Slopify is still starting. Wait a moment, reload the page and try again.",
  });
}

export function revisionRoutes(deps: AppDeps) {
  return (
    new Hono()
      .post("/:id/revisions/prepare", zValidator("param", projectParam, onInvalid), async (c) => {
        const projectId = c.req.valid("param").id;
        const result = await ensureBaseline(deps, projectId);
        return result.ok ? c.json(result) : refused(c, deps, projectId, result);
      })
      .get("/:id/revisions", zValidator("param", projectParam, onInvalid), (c) => {
        const projectId = c.req.valid("param").id;
        return projectExists(deps.db, projectId)
          ? c.json({
              revisions: listRevisionHistory(deps.db, projectId),
              agentActions: agentActionsOf(deps.db, projectId),
            })
          : refused(c, deps, projectId, { reason: "no-project" });
      })
      // `?for=page` is the project page's own reading of it (`pageView`).
      .get("/:id/revisions/:revisionId", zValidator("param", revisionParam, onInvalid), (c) => {
        const { id: projectId, revisionId } = c.req.valid("param");
        const view = getRevisionView(deps, projectId, revisionId);
        return view === undefined
          ? refused(c, deps, projectId, { reason: "no-revision" })
          : c.json({ view: c.req.query("for") === "page" ? pageView(view) : view });
      })
      // Compare with previous: the picture this one replaced, or null.
      .get(
        "/:id/revisions/:revisionId/earlier-picture/:recordId",
        zValidator("param", revisionParam.extend({ recordId: id }), onInvalid),
        (c) => {
          const { id: projectId, revisionId, recordId } = c.req.valid("param");
          return c.json({
            earlier: earlierPicture(deps, projectId, revisionId, recordId) ?? null,
          });
        },
      )
      // Chunk keys in spoken order, so the Narration editor numbers chunks the way a subtitle
      // error names them. Building the plan is the costly part, so it has its own request.
      .get(
        "/:id/revisions/:revisionId/narration-chunks",
        zValidator("param", revisionParam, onInvalid),
        (c) => {
          const { id: projectId, revisionId } = c.req.valid("param");
          let chunks: ReturnType<typeof narrationChunkOrder>;
          try {
            chunks = narrationChunkOrder(deps, projectId, revisionId);
          } catch {
            chunks = undefined;
          }
          return c.json({ chunks: chunks ?? null });
        },
      )
      .post(
        "/:id/revisions",
        zValidator("param", projectParam, onInvalid),
        zValidator("json", saveBody, onInvalid),
        async (c) => {
          const projectId = c.req.valid("param").id;
          const result = await saveRevision(deps, { projectId, ...c.req.valid("json") });
          if (!result.ok) return refused(c, deps, projectId, result);
          deps.hub.emit(projectId, { type: "project.updated", projectId });
          return c.json(result);
        },
      )
      .post(
        "/:id/revisions/restore",
        zValidator("param", projectParam, onInvalid),
        zValidator("json", restoreBody, onInvalid),
        async (c) => {
          const projectId = c.req.valid("param").id;
          const result = await restoreRevision(deps, { projectId, ...c.req.valid("json") });
          if (!result.ok) return refused(c, deps, projectId, result);
          deps.hub.emit(projectId, { type: "project.updated", projectId });
          return c.json(result);
        },
      )
      .post(
        "/:id/rebuild/preview",
        zValidator("param", projectParam, onInvalid),
        zValidator("json", previewRebuildSchema, onInvalid),
        async (c) => {
          if (deps.rebuild === undefined) return unavailable(c);
          const projectId = c.req.valid("param").id;
          const result = await previewRebuild(deps.rebuild, { projectId, ...c.req.valid("json") });
          return result.ok ? c.json(result) : refused(c, deps, projectId, result);
        },
      )
      .post(
        "/:id/rebuild",
        zValidator("param", projectParam, onInvalid),
        zValidator("json", startRebuildSchema, onInvalid),
        async (c) => {
          if (deps.rebuild === undefined) return unavailable(c);
          const projectId = c.req.valid("param").id;
          const result = await startRebuild(deps.rebuild, { projectId, ...c.req.valid("json") });
          return result.ok ? c.json(result, 202) : refused(c, deps, projectId, result);
        },
      )
  );
}
