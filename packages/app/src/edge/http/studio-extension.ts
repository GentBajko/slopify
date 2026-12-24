import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import { projectChannels } from "../../slices/channels/repo.js";
import { readSetting } from "../../slices/settings/repo.js";
import { findDownload } from "../../slices/storage/downloads.js";
import { backfillVideos } from "../../slices/studio/backfill.js";
import { studioUploadUrl } from "../../slices/studio/model.js";
import { packItem, uploadPack } from "../../slices/studio/pack.js";
import { fillOnly, readFillQueue, removeFill } from "../../slices/studio/queue.js";
import { readLeadHours, releasesOf } from "../../slices/studio/releases.js";
import { autoCommentKey, bearerToken, pairStudioExtension } from "../../slices/studio/settings.js";
import { abVariantSchema, saveAbResult } from "../../slices/studio/stats.js";
import {
  confirmUpload,
  doneVideos,
  forgetVideo,
  recordedVideos,
  recordVideo,
  setAbState,
  setChecks,
  setTaskState,
  videoIdPattern,
  videoOf,
  waitingTasks,
  type YoutubeVideo,
} from "../../slices/studio/videos.js";
import type { AppDeps } from "./app.js";
import { extensionAuth } from "./extension-auth.js";
import { idString } from "./ids.js";
import { onInvalid, problem } from "./problem.js";
import { unknownProject } from "./refusal.js";
import { projectParam, queueItemBody, type ReleasePlanner, shortField } from "./studio-plan.js";

const fileParam = z.object({
  projectId: idString,
  asset: z
    .string()
    .max(64)
    .regex(/^[a-z0-9-]+$/),
});
const extVideoBody = z.object({
  projectId: idString,
  short: shortField,
  videoId: z.string().regex(videoIdPattern),
  // `/ext/video/done`: the captions went in during the upload dialog's Video elements step.
  captionsAdded: z.boolean().optional(),
});
const goneBody = z.object({
  videos: z.array(extVideoBody).max(1000),
  confirmed: z.array(extVideoBody).max(1000).optional(),
});
// "ab": the extension set up (or couldn't set up) A/B Testing on the video's Details page.
const taskResultBody = z.object({
  task: z.enum(["finish", "comment", "ab"]),
  projectId: idString,
  short: shortField,
  ok: z.boolean(),
  message: z.string().max(2000),
});
// An A/B test's result as Studio shows it; older extensions also send numbers, which are ignored.
const statsBody = z.object({
  projectId: idString,
  short: shortField,
  videoId: z.string().regex(videoIdPattern),
  abVariants: z.array(abVariantSchema).max(3).optional(),
});
const backfillBody = z.object({
  videos: z
    .array(
      z.object({
        title: z.string().max(200),
        videoId: z.string().regex(videoIdPattern),
        checks: z.string().max(100).optional(),
      }),
    )
    .max(200),
  close: z.boolean().optional(),
});

// The routes the Slopify Studio extension calls. Only the paired extension may: every request
// carries the pairing token, and the CORS headers name its origin.
export function studioExtensionRoutes(deps: AppDeps, plan: ReleasePlanner) {
  const { sampleRefused, planned, finishedProjects } = plan;
  const { allowOrigin, refused, paired } = extensionAuth(deps.db);
  return (
    new Hono()
      .options("/ext/pair", (c) => {
        allowOrigin(c, true);
        return c.body(null, 204);
      })
      .options("/ext/*", (c) => {
        allowOrigin(c, false);
        return c.body(null, 204);
      })
      .post("/ext/pair", (c) => {
        allowOrigin(c, true);
        const result = pairStudioExtension(
          deps.db,
          bearerToken(c.req.header("authorization")),
          c.req.header("origin"),
          deps.clock.now(),
        );
        if (!result.ok)
          return result.reason === "bad-token"
            ? refused(c)
            : problem(c, {
                status: 403,
                detail:
                  "Only the Slopify Studio browser extension can pair with Slopify. Install it (see Settings → YouTube Studio and posting) and pair from its options page.",
              });
        // The origin is paired now; the response carries its headers.
        allowOrigin(c, false);
        return c.json({ paired: true, origin: result.pairing.origin });
      })
      .get("/ext/pack", paired, (c) => {
        // The first waiting item that can still be filled; one whose project or short is gone
        // leaves the queue.
        const now = deps.clock.now();
        let gone = 0;
        for (const entry of readFillQueue(deps.db, now)) {
          const result = uploadPack(deps, entry.projectId);
          const item = result.ok ? packItem(result.pack, entry.short ?? undefined) : undefined;
          if (result.ok && item !== undefined) {
            const waiting = readFillQueue(deps.db, now).length;
            return c.json({ pack: result.pack, item, waiting });
          }
          removeFill(deps.db, entry.projectId, entry.short, now);
          gone += 1;
        }
        return problem(c, {
          status: 404,
          detail:
            gone > 0
              ? "The project chosen to fill in is gone. In Slopify, open the project again, press Copy for YouTube Studio, then Fill in YouTube Studio."
              : "Nothing is waiting to be filled in. In Slopify, open the project, press Copy for YouTube Studio, then Fill in YouTube Studio.",
        });
      })
      // The extension filled an item: it leaves the queue, so the next upload dialog takes the
      // next one.
      .post("/ext/filled", zValidator("json", queueItemBody, onInvalid), paired, (c) => {
        const { projectId, short } = c.req.valid("json");
        const left = removeFill(deps.db, projectId, short ?? null, deps.clock.now());
        return c.json({ waiting: left.length });
      })
      // Rows of Studio's Content list (title and video id), matched to projects by title so
      // uploads made by hand get their links too (`backfill.ts`).
      .post("/ext/backfill", zValidator("json", backfillBody, onInvalid), paired, (c) => {
        const { videos } = c.req.valid("json");
        const found = backfillVideos(deps, videos, deps.clock.now().toISOString());
        for (const video of videos)
          if (video.checks !== undefined) setChecks(deps.db, video.videoId, video.checks);
        return c.json({ found });
      })
      // The extension popup: finished projects not marked uploaded, each with its video and
      // shorts, and which of them are on YouTube already (`youtube_videos`).
      .get("/ext/ready", paired, (c) => {
        const projects = finishedProjects().flatMap((project) => {
          planned(project.id);
          const result = uploadPack(deps, project.id);
          if (!result.ok || result.pack.items[0]?.video == null) return [];
          return [
            {
              projectId: project.id,
              title: project.title,
              items: result.pack.items.map((item) => ({
                kind: item.kind,
                short: item.short ?? null,
                title: item.title,
                ready: item.video !== null,
                uploaded: videoOf(deps.db, project.id, item.short ?? null)?.uploadState === "done",
                started: videoOf(deps.db, project.id, item.short ?? null)?.uploadState === "filled",
                ...(videoOf(deps.db, project.id, item.short ?? null) === undefined
                  ? {}
                  : { videoId: videoOf(deps.db, project.id, item.short ?? null)?.videoId }),
                ...(item.scheduleAt === undefined
                  ? {}
                  : {
                      scheduleAt: item.scheduleAt,
                      // When it must be scheduled by, so the checks finish before release.
                      uploadBy: new Date(
                        Date.parse(item.scheduleAt) - readLeadHours(deps.db) * 3_600_000,
                      ).toISOString(),
                    }),
              })),
            },
          ];
        });
        return c.json({ projects });
      })
      // The popup's click: only that upload waits, and the extension opens Studio's
      // upload page, where the dialog takes it.
      .post("/ext/upload", zValidator("json", queueItemBody, onInvalid), paired, (c) => {
        const { projectId, short } = c.req.valid("json");
        const sample = sampleRefused(c, projectId);
        if (sample !== undefined) return sample;
        const result = uploadPack(deps, projectId);
        if (!result.ok || packItem(result.pack, short ?? undefined) === undefined)
          return problem(c, {
            status: 404,
            detail: "That upload isn't in the project any more. Open the popup again.",
          });
        planned(projectId);
        fillOnly(deps.db, [{ projectId, short: short ?? null }], deps.clock.now());
        return c.json({ url: studioUploadUrl });
      })
      // The popup's Upload all Shorts: each short not on YouTube yet waits, in order, and the
      // upload dialogs take them one after another.
      .post(
        "/ext/upload-all",
        zValidator("json", z.object({ projectId: idString }), onInvalid),
        paired,
        (c) => {
          const { projectId } = c.req.valid("json");
          const sample = sampleRefused(c, projectId);
          if (sample !== undefined) return sample;
          planned(projectId);
          const result = uploadPack(deps, projectId);
          if (!result.ok) return unknownProject(c);
          const shorts = result.pack.items.filter(
            (item) =>
              item.kind === "short" &&
              item.video !== null &&
              videoOf(deps.db, projectId, item.short ?? null)?.uploadState !== "done",
          );
          fillOnly(
            deps.db,
            shorts.map((item) => ({ projectId, short: item.short ?? null })),
            deps.clock.now(),
          );
          return c.json({ url: studioUploadUrl, count: shorts.length });
        },
      )
      // One project's upload pack, for a Studio page opened for one of its uploads.
      .get("/ext/packs/:projectId", zValidator("param", projectParam, onInvalid), paired, (c) => {
        const result = uploadPack(deps, c.req.valid("param").projectId);
        return result.ok ? c.json(result.pack) : unknownProject(c);
      })
      // What waits for the extension on YouTube's side: the Details touches after an upload,
      // and the comments to pin once public.
      .get("/ext/tasks", paired, (c) => {
        const withItems = (videos: readonly YoutubeVideo[]) =>
          videos.flatMap((video) => {
            const result = uploadPack(deps, video.projectId);
            const item = result.ok ? packItem(result.pack, video.short ?? undefined) : undefined;
            return item === undefined
              ? []
              : [{ projectId: video.projectId, short: video.short, videoId: video.videoId, item }];
          });
        // A video on YouTube, due in the coming weeks, whose checks Studio hasn't cleared (or
        // the extension hasn't read): the extension reads the Content list for them.
        const soon = deps.clock.now().getTime();
        const checks = doneVideos(deps.db).some((video) => {
          if (video.checks === "ok") return false;
          const at = releasesOf(deps.db, video.projectId).find(
            (release) => release.short === (video.short ?? 0),
          )?.at;
          return at !== undefined && at !== "" && Date.parse(at) > soon;
        });
        return c.json({
          finish: withItems(waitingTasks(deps.db, "finish")),
          comments: withItems(waitingTasks(deps.db, "comment")),
          checks,
        });
      })
      .post("/ext/task-result", zValidator("json", taskResultBody, onInvalid), paired, (c) => {
        const { task, projectId, short, ok, message } = c.req.valid("json");
        if (task === "ab")
          setAbState(
            deps.db,
            projectId,
            short ?? null,
            ok ? "started" : "failed",
            message,
            deps.clock.now().toISOString(),
          );
        else setTaskState(deps.db, task, projectId, short ?? null, ok ? "done" : "failed", message);
        return c.json({ ok: true });
      })
      // The long videos whose A/B test is running (the extension reported setting it up), for
      // the extension to read each result.
      .get("/ext/known-videos", paired, (c) => {
        return c.json({
          videos: doneVideos(deps.db)
            .filter((video) => video.short === null && video.abState === "started")
            .map((video) => ({
              projectId: video.projectId,
              short: video.short,
              videoId: video.videoId,
            })),
        });
      })
      // Every video Slopify takes to be on YouTube, and every upload it saw start, for the
      // extension to ask Studio whether each still exists and which Studio has scheduled.
      .get("/ext/recorded-videos", paired, (c) => {
        const channels = projectChannels(deps.db);
        return c.json({
          videos: recordedVideos(deps.db).map((video) => ({
            projectId: video.projectId,
            short: video.short,
            videoId: video.videoId,
            uploadState: video.uploadState,
            channelId: channels.get(video.projectId) ?? null,
          })),
        });
      })
      // Videos Studio says were deleted: each is forgotten, as Deleted on YouTube does, so it
      // can be uploaded again. Uploads Studio has scheduled or published whose confirmation
      // the upload dialog missed are confirmed. A slot that has since become another video
      // keeps it.
      .post("/ext/gone", zValidator("json", goneBody, onInvalid), paired, (c) => {
        const body = c.req.valid("json");
        let forgotten = 0;
        for (const { projectId, short, videoId } of body.videos) {
          if (videoOf(deps.db, projectId, short ?? null)?.videoId !== videoId) continue;
          forgetVideo(deps.db, projectId, short ?? null, deps.clock.now().toISOString());
          deps.hub.emit(projectId, { type: "project.updated", projectId });
          forgotten++;
        }
        let confirmed = 0;
        for (const { projectId, short, videoId } of body.confirmed ?? []) {
          const video = videoOf(deps.db, projectId, short ?? null);
          if (video?.videoId !== videoId || video.uploadState !== "filled") continue;
          confirmVideoUpload(deps, projectId, short ?? null, videoId);
          deps.hub.emit(projectId, { type: "project.updated", projectId });
          confirmed++;
        }
        return c.json({ forgotten, confirmed });
      })
      .post("/ext/stats", zValidator("json", statsBody, onInvalid), paired, (c) => {
        const body = c.req.valid("json");
        const readAt = deps.clock.now().toISOString();
        if (body.abVariants !== undefined && body.abVariants.length > 1)
          saveAbResult(deps.db, {
            projectId: body.projectId,
            short: body.short ?? null,
            videoId: body.videoId,
            readAt,
            variants: body.abVariants,
          });
        return c.json({ ok: true });
      })
      // The extension read the new video's id from Studio's upload dialog. It is "filled" until
      // Studio says it was scheduled or published (`/ext/video/done`): a cancelled upload isn't
      // on YouTube.
      .post("/ext/video", zValidator("json", extVideoBody, onInvalid), paired, (c) => {
        const { projectId, short, videoId } = c.req.valid("json");
        recordVideo(
          deps.db,
          projectId,
          short ?? null,
          videoId,
          deps.clock.now().toISOString(),
          "filled",
        );
        return c.json({ recorded: true });
      })
      // Studio showed "Video scheduled" or "Video published". An upload with an A/B test to run
      // (other titles, or several thumbnails) now waits for its video to be public: scheduled
      // videos are private until then, and Studio tests only public ones.
      .post("/ext/video/done", zValidator("json", extVideoBody, onInvalid), paired, (c) => {
        const { projectId, short, videoId, captionsAdded } = c.req.valid("json");
        confirmVideoUpload(deps, projectId, short ?? null, videoId, captionsAdded === true);
        return c.json({ confirmed: true });
      })
      .get(
        "/ext/files/:projectId/:asset",
        zValidator("param", fileParam, onInvalid),
        paired,
        (c) => {
          const { projectId, asset } = c.req.valid("param");
          // Only a pack's own files, its videos, thumbnails and captions: the extension puts the
          // video into Studio's upload dialog, the thumbnails into Details and the captions file
          // into Subtitles, and needs nothing else.
          const result = uploadPack(deps, projectId);
          const listed =
            result.ok &&
            result.pack.items.some(
              (item) =>
                item.video?.asset === asset ||
                item.captions?.asset === asset ||
                item.thumbnails.some((thumbnail) => thumbnail.asset === asset),
            );
          const found = listed ? findDownload(deps, projectId, asset) : undefined;
          if (found === undefined || !found.ok)
            return problem(c, {
              status: 404,
              detail:
                "That file isn't in the project's upload pack any more. Reload the project in Slopify and press Fill in YouTube Studio again.",
            });
          return c.body(Readable.toWeb(createReadStream(found.download.path)), 200, {
            "content-type": found.download.contentType,
            "content-length": String(found.download.bytes),
            "x-content-type-options": "nosniff",
          });
        },
      )
  );
}

// Studio said the upload was scheduled or published: it is on YouTube, and the Details touches
// (a short's related video, the long video's end screen and captions, unless they went in
// during the upload) wait for the extension, the pinned comment for the video to be public.
function confirmVideoUpload(
  deps: AppDeps,
  projectId: string,
  short: number | null,
  videoId: string,
  captionsAdded = false,
): void {
  const at = deps.clock.now().toISOString();
  if (!confirmUpload(deps.db, projectId, short, videoId, at))
    recordVideo(deps.db, projectId, short, videoId, at);
  const confirmedPack = uploadPack(deps, projectId);
  const confirmedItem = confirmedPack.ok
    ? packItem(confirmedPack.pack, short ?? undefined)
    : undefined;
  if (
    confirmedItem !== undefined &&
    (confirmedItem.relatedVideoId !== undefined ||
      confirmedItem.endScreenVideoId !== undefined ||
      (confirmedItem.captions !== undefined && !captionsAdded))
  )
    setTaskState(deps.db, "finish", projectId, short, "waiting", null);
  if (
    confirmedItem?.kind === "video" &&
    confirmedItem.pinnedComment !== undefined &&
    readSetting(deps.db, autoCommentKey) === "on"
  )
    setTaskState(deps.db, "comment", projectId, short, "waiting", null);
}
