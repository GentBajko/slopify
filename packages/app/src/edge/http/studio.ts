import { createReadStream, statSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { zValidator } from "@hono/zod-validator";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { transact } from "../../kernel/db/tx.js";
import { derive } from "../../kernel/runner/graph.js";
import { listProjectHeads } from "../../slices/admission/heads.js";
import { listProjects, projectById, stageStandingsByProject } from "../../slices/admission/repo.js";
import { channelById, projectChannels } from "../../slices/channels/repo.js";
import { isSampleProject, sampleProjectIds } from "../../slices/onboarding/sample.js";
import { scheduleById, scheduleRunOfProject } from "../../slices/schedules/repo.js";
import { readSetting, writeSetting } from "../../slices/settings/repo.js";
import { findDownload } from "../../slices/storage/downloads.js";
import { backfillVideos } from "../../slices/studio/backfill.js";
import { releaseCalendar } from "../../slices/studio/calendar.js";
import {
  type FillQueueItem,
  playlistUses,
  studioPlaylistMax,
  studioUploadUrl,
} from "../../slices/studio/model.js";
import { packItem, uploadPack, videoMade } from "../../slices/studio/pack.js";
import { writeUploadPick } from "../../slices/studio/pick.js";
import {
  postingPlanSchema,
  readPlan,
  readStoredPlan,
  weekdayIn,
  writePlan,
} from "../../slices/studio/plan.js";
import { leadHoursMax, seriesOf } from "../../slices/studio/plan-model.js";
import {
  enqueueFill,
  type FillEntry,
  fillOnly,
  readFillQueue,
  removeFill,
} from "../../slices/studio/queue.js";
import {
  allReleases,
  freeSlots,
  lineZone,
  type PlanWho,
  planReleases,
  readLeadHours,
  releasesOf,
  setRelease,
  swapReleases,
  writeLeadHours,
} from "../../slices/studio/releases.js";
import {
  autoCommentKey,
  bearerToken,
  pairStudioExtension,
  readChannelPlaylists,
  readStudioPlaylists,
  resetStudioPairing,
  saveProjectPlaylists,
  saveRealFootage,
  saveStudioPlaylists,
  studioPairing,
  studioPlaylistsMax,
  studioPlaylistsProblem,
} from "../../slices/studio/settings.js";
import { abResults, abVariantSchema, saveAbResult } from "../../slices/studio/stats.js";
import {
  confirmUpload,
  doneVideos,
  forgetVideo,
  projectVideos,
  recordedVideos,
  recordVideo,
  setAbState,
  setChecks,
  setTaskState,
  videoIdOf,
  videoIdPattern,
  videoOf,
  waitingTasks,
  type YoutubeVideo,
} from "../../slices/studio/videos.js";
import { setAsideProjects, uploadedProjects } from "../../slices/uploads/repo.js";
import type { AppDeps } from "./app.js";
import { extensionAuth } from "./extension-auth.js";
import { idString } from "./ids.js";
import { onInvalid, problem } from "./problem.js";
import { fromSlopifyPage } from "./same-page.js";

const id = idString;
const projectParam = z.object({ projectId: id });
const fileParam = z.object({
  projectId: id,
  asset: z
    .string()
    .max(64)
    .regex(/^[a-z0-9-]+$/),
});
const chooseBody = z.object({ short: z.number().int().min(1).max(99).optional() });
const queueItemBody = z.object({
  projectId: id,
  short: z.number().int().min(1).max(99).nullable().optional(),
});
const playlistsBody = z.object({
  playlists: z
    .array(
      z.object({
        name: z.string().max(studioPlaylistMax * 2),
        byDefault: z.boolean(),
        // Long videos, shorts or both (absent: both).
        for: z.enum(playlistUses).optional(),
      }),
    )
    .max(studioPlaylistsMax),
  // A channel's own list; absent is the default every other channel uses.
  channelId: id.optional(),
});
// The names this project's uploads go into; null goes back to the channel's defaults.
const projectPlaylistsBody = z.object({
  playlists: z.array(z.string().max(studioPlaylistMax)).max(studioPlaylistsMax).nullable(),
});
const realFootageBody = z.object({ realFootage: z.boolean() });
const pickBody = z.object({
  title: z.number().int().min(0).max(9),
  thumbnail: z.number().int().min(0).max(9),
});
const shortField = z.number().int().min(1).max(99).nullable().optional();
const extVideoBody = z.object({
  projectId: id,
  short: shortField,
  videoId: z.string().regex(videoIdPattern),
  // `/ext/video/done`: the captions went in during the upload dialog's Video elements step.
  captionsAdded: z.boolean().optional(),
});
const goneBody = z.object({
  videos: z.array(extVideoBody).max(1000),
  confirmed: z.array(extVideoBody).max(1000).optional(),
});
const videoLinkBody = z.object({ short: shortField, link: z.string().max(500) });
const slotBody = z.object({
  slot: z.object({ row: z.string().min(1).max(20), longAt: z.string().max(40) }).nullable(),
});
// "ab": the extension set up (or couldn't set up) A/B Testing on the video's Details page.
const taskResultBody = z.object({
  task: z.enum(["finish", "comment", "ab"]),
  projectId: id,
  short: shortField,
  ok: z.boolean(),
  message: z.string().max(2000),
});
// An A/B test's result as Studio shows it; older extensions also send numbers, which are ignored.
const statsBody = z.object({
  projectId: id,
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
// The extension builds the app ships (`scripts/copy-extension.mjs`), by browser.
const extensionFiles: Readonly<Record<string, string>> = {
  "chrome.zip": "slopify-studio-chrome.zip",
  "firefox.zip": "slopify-studio-firefox.zip",
};
const extensionParam = z.object({ file: z.enum(["chrome.zip", "firefox.zip"]) });

// The Studio routes. The ones under `/ext` are the only routes of the app a page from another
// origin may read, and only the paired browser extension: every request carries the pairing
// token, and the CORS headers name the paired extension's origin, never a web page's and never
// `*`. The rest are the Slopify page's own, refused from any other origin.
export function studioRoutes(deps: AppDeps) {
  // What waits to be filled, with each project's title; entries whose project is gone are left
  // out (the extension drops them when it reaches them).
  const queueView = (entries: readonly FillEntry[]): readonly FillQueueItem[] =>
    entries.flatMap((entry) => {
      const project = projectById(deps.db, entry.projectId);
      return project === undefined ? [] : [{ ...entry, projectTitle: project.title }];
    });

  const samePage = (c: Context): Response | undefined => {
    if (fromSlopifyPage(c, deps.remoteAccess?.remoteHost)) return undefined;
    return problem(c, {
      status: 403,
      detail:
        "For your safety, YouTube Studio settings can only be changed from the Slopify page itself. Open Slopify and try again there.",
    });
  };
  const { allowOrigin, refused, allowed: extAllowed } = extensionAuth(deps.db);
  // The bundled samples are read-only and never go to YouTube, so nothing here writes a
  // release, a link, a pick or a fill for one, as the project routes refuse its writes
  // (`app.ts`). Reading them stays open: the sample's page shows what a finished video offers.
  const sampleRefused = (c: Context, ...projectIds: readonly string[]): Response | undefined =>
    projectIds.some((one) => isSampleProject(deps.db, one))
      ? problem(c, {
          status: 409,
          detail:
            "This is a sample project, which is read-only: it isn't on YouTube and can't be. Press Make my own copy at the top of its page to post your own.",
          extensions: { reason: "sample-read-only" },
        })
      : undefined;

  // A project's place in the plan: its series, and the schedule and run day that made it.
  const whoOf = (projectId: string, series: string): PlanWho => {
    const run = scheduleRunOfProject(deps.db, projectId);
    if (run === undefined) return { series };
    const schedule = scheduleById(deps.db, run.scheduleId);
    return {
      series,
      schedule: run.scheduleId,
      runDay: weekdayIn(schedule?.timezone ?? "UTC", new Date(run.scheduledFor)),
    };
  };
  // A project ready to upload gets its release times from the posting plan when its upload is
  // prepared (`releases.ts`).
  // A long video already on YouTube keeps when it went up; its shorts still get times.
  // A sample never gets a time: it isn't going to YouTube.
  const planned = (projectId: string, plan = readPlan(deps.db)): void => {
    if (isSampleProject(deps.db, projectId)) return;
    const long = videoOf(deps.db, projectId, null);
    const out = long?.uploadState === "done" ? long.recordedAt : undefined;
    // Known before its pack is built, which reads every file the project made.
    if (out === undefined && !videoMade(deps.db, projectId)) return;
    const result = uploadPack(deps, projectId);
    if (!result.ok || (out === undefined && result.pack.items[0]?.video == null)) return;
    planReleases(
      deps.db,
      plan,
      {
        id: projectId,
        ...whoOf(projectId, result.pack.series),
        shorts: result.pack.items.filter((item) => item.kind === "short").length,
        ...(out === undefined ? {} : { longOut: out }),
      },
      deps.clock.now(),
    );
  };
  // Settings shows only the lines saved there; each schedule shows its own.
  const planBody = () => ({
    plan: readStoredPlan(deps.db),
    leadHours: readLeadHours(deps.db),
    series: [...new Set(listProjects(deps.db).map((project) => seriesOf(project.config)))]
      .filter((one) => one !== "")
      .toSorted(),
  });
  const slotChoices = (projectId: string, series: string) =>
    freeSlots(deps.db, readPlan(deps.db), whoOf(projectId, series), deps.clock.now(), 9);
  // Finished projects not marked uploaded: the popup's list and the calendar's candidates. The
  // samples are never among them.
  const finishedProjects = () => {
    const uploads = uploadedProjects(deps.db);
    const aside = setAsideProjects(deps.db);
    const samples = new Set(Object.values(sampleProjectIds(deps.db)));
    const standings = stageStandingsByProject(deps.db);
    return listProjectHeads(deps.db).filter((project) => {
      if (uploads.has(project.id) || samples.has(project.id)) return false;
      const state = derive(standings.get(project.id) ?? [], project.paused === true);
      return (
        state === "done" || state === "partial" || (state === "pending" && aside.has(project.id))
      );
    });
  };
  return (
    new Hono()
      .get("/settings", (c) => {
        // The token is read only by the Slopify page, never by another origin's.
        const denied = samePage(c);
        if (denied !== undefined) return denied;
        return c.json({
          playlists: readStudioPlaylists(deps.db),
          channelPlaylists: readChannelPlaylists(deps.db),
          pairing: studioPairing(deps.db),
          autoComment: readSetting(deps.db, autoCommentKey) === "on",
          unpacked: deps.unpackedExtension ?? null,
        });
      })
      // Post and pin each video's comment once it is public (opt-in: it posts in your name).
      .put(
        "/settings/auto-comment",
        zValidator("json", z.object({ on: z.boolean() }), onInvalid),
        (c) => {
          const denied = samePage(c);
          if (denied !== undefined) return denied;
          writeSetting(deps.db, autoCommentKey, c.req.valid("json").on ? "on" : "off");
          return c.json({ autoComment: c.req.valid("json").on });
        },
      )
      // The posting plan, its lead time, and the series the projects use (for the lines' picker).
      .get("/plan", (c) => c.json(planBody()))
      .put("/plan", zValidator("json", postingPlanSchema, onInvalid), (c) => {
        const denied = samePage(c);
        if (denied !== undefined) return denied;
        writePlan(deps.db, c.req.valid("json"));
        return c.json(planBody());
      })
      .put(
        "/settings/lead-hours",
        zValidator(
          "json",
          z.object({ hours: z.number().int().min(1).max(leadHoursMax) }).strict(),
          onInvalid,
        ),
        (c) => {
          const denied = samePage(c);
          if (denied !== undefined) return denied;
          writeLeadHours(deps.db, c.req.valid("json").hours);
          return c.json(planBody());
        },
      )
      // Calendar → Releases: the coming weeks' long videos and shorts with their times and
      // states, the plan's free times, and the finished projects that could fill them.
      .get(
        "/releases",
        zValidator("query", z.object({ weeks: z.coerce.number().int().min(1).max(8).optional() })),
        (c) => {
          const denied = samePage(c);
          if (denied !== undefined) return denied;
          const finished = finishedProjects();
          // Every finished project gets its times, and so does any project already holding a
          // release (its shorts may still need theirs).
          const plan = readPlan(deps.db);
          for (const id of new Set([
            ...finished.map((project) => project.id),
            ...allReleases(deps.db).map((release) => release.projectId),
          ]))
            planned(id, plan);
          return c.json(
            releaseCalendar(deps, {
              now: deps.clock.now(),
              weeks: c.req.valid("query").weeks ?? 2,
              candidates: finished.map((project) => project.id),
            }),
          );
        },
      )
      // One project's release times (its long video and each short, with their upload-by), the
      // plan's free times for its series, for the project page's Release block.
      .get("/releases/:projectId", zValidator("param", projectParam, onInvalid), (c) => {
        const { projectId } = c.req.valid("param");
        planned(projectId);
        const pack = uploadPack(deps, projectId);
        if (!pack.ok) return unknownProject(c);
        const leadMs = readLeadHours(deps.db) * 3_600_000;
        const releases = releasesOf(deps.db, projectId);
        // The long video is on YouTube once its link is known or the project is marked
        // uploaded (one fact, `videos.ts`); a short only by its own link.
        const uploaded = uploadedProjects(deps.db).has(projectId);
        return c.json({
          leadHours: readLeadHours(deps.db),
          // The zone its times are read in: its line's schedule's, else the plan's.
          timeZone: lineZone(
            readPlan(deps.db),
            releases.find((release) => release.short === 0)?.line ?? null,
          ),
          items: pack.pack.items
            .filter((item) => item.video !== null || item.kind === "video")
            .map((item) => {
              const short = item.short ?? 0;
              const at = releases.find((release) => release.short === short)?.at ?? "";
              return {
                short,
                title: item.title,
                at: at === "" ? null : at,
                uploadBy: at === "" ? null : new Date(Date.parse(at) - leadMs).toISOString(),
                onYoutube:
                  videoOf(deps.db, projectId, item.short ?? null)?.uploadState === "done" ||
                  (item.kind === "video" && uploaded),
              };
            }),
          free: slotChoices(projectId, pack.pack.series),
        });
      })
      // Swap with…: two videos trade their release times; their shorts follow each.
      .post(
        "/releases/:projectId/swap",
        zValidator("param", projectParam, onInvalid),
        zValidator("json", z.object({ with: id }).strict(), onInvalid),
        (c) => {
          const denied = samePage(c);
          if (denied !== undefined) return denied;
          const { projectId } = c.req.valid("param");
          const other = c.req.valid("json").with;
          const sample = sampleRefused(c, projectId, other);
          if (sample !== undefined) return sample;
          const swapped = transact(deps.db, () =>
            swapReleases(deps.db, projectId, other, deps.clock.now()),
          );
          if (!swapped)
            return problem(c, {
              status: 409,
              detail:
                "Both videos need a release time to swap. Give this one a time first, or reload the page and pick another video.",
            });
          planned(projectId);
          planned(other);
          return c.json({ releases: releasesOf(deps.db, projectId) });
        },
      )
      // Moves one release (a time), sets it to "not scheduled" (null), or puts a project into a
      // free time of the plan (short 0 with its line).
      .put(
        "/releases/:projectId",
        zValidator("param", projectParam, onInvalid),
        zValidator(
          "json",
          z
            .object({
              short: z.number().int().min(0).max(99),
              at: z.iso.datetime().nullable(),
              line: z.string().min(1).max(20).optional(),
            })
            .strict(),
          onInvalid,
        ),
        (c) => {
          const denied = samePage(c);
          if (denied !== undefined) return denied;
          const { projectId } = c.req.valid("param");
          const sample = sampleRefused(c, projectId);
          if (sample !== undefined) return sample;
          if (uploadPack(deps, projectId).ok === false) return unknownProject(c);
          const { short, at, line } = c.req.valid("json");
          setRelease(deps.db, projectId, short, at ?? "", line ?? null, deps.clock.now());
          planned(projectId);
          return c.json({ releases: releasesOf(deps.db, projectId) });
        },
      )
      .put("/settings/playlists", zValidator("json", playlistsBody, onInvalid), (c) => {
        const denied = samePage(c);
        if (denied !== undefined) return denied;
        const { playlists: raw, channelId } = c.req.valid("json");
        if (channelId !== undefined && channelById(deps.db, channelId) === undefined)
          return problem(c, {
            status: 404,
            detail:
              "The playlists weren't saved: that channel no longer exists. Reload Settings → YouTube Studio and posting and pick the channel again.",
          });
        const invalid = studioPlaylistsProblem(raw);
        if (invalid !== undefined)
          return problem(c, {
            status: 400,
            detail: invalid,
            extensions: { fields: [{ field: "playlists", message: invalid }] },
          });
        return c.json({
          playlists: saveStudioPlaylists(deps.db, raw, channelId),
          channelId: channelId ?? null,
        });
      })
      .post("/settings/pairing", (c) => {
        const denied = samePage(c);
        if (denied !== undefined) return denied;
        return c.json({ pairing: resetStudioPairing(deps.db) });
      })
      .get("/packs/:projectId", zValidator("param", projectParam, onInvalid), (c) => {
        const { projectId } = c.req.valid("param");
        planned(projectId);
        const result = uploadPack(deps, projectId);
        if (!result.ok) return unknownProject(c);
        return c.json({ ...result.pack, slotChoices: slotChoices(projectId, result.pack.series) });
      })
      // Copy for YouTube Studio's Release picker: another free time of the plan, or none.
      .put(
        "/packs/:projectId/slot",
        zValidator("param", projectParam, onInvalid),
        zValidator("json", slotBody, onInvalid),
        (c) => {
          const denied = samePage(c);
          if (denied !== undefined) return denied;
          const { projectId } = c.req.valid("param");
          const sample = sampleRefused(c, projectId);
          if (sample !== undefined) return sample;
          const wanted = c.req.valid("json").slot;
          const before = uploadPack(deps, projectId);
          if (!before.ok) return unknownProject(c);
          if (wanted === null) setRelease(deps.db, projectId, 0, "", null, deps.clock.now());
          else {
            const free = slotChoices(projectId, before.pack.series).some(
              (one) => one.row === wanted.row && one.longAt === wanted.longAt,
            );
            if (!free)
              return problem(c, {
                status: 409,
                detail:
                  "That time is taken or past. Close Copy for YouTube Studio, open it again and choose one of the times it lists.",
              });
            setRelease(deps.db, projectId, 0, wanted.longAt, wanted.row, deps.clock.now());
          }
          planned(projectId);
          const result = uploadPack(deps, projectId);
          return result.ok
            ? c.json({ ...result.pack, slotChoices: slotChoices(projectId, result.pack.series) })
            : unknownProject(c);
        },
      )
      // Copy for YouTube Studio's AI use tick: the project's uploaded clips are real footage.
      .put(
        "/packs/:projectId/real-footage",
        zValidator("param", projectParam, onInvalid),
        zValidator("json", realFootageBody, onInvalid),
        (c) => {
          const denied = samePage(c);
          if (denied !== undefined) return denied;
          const { projectId } = c.req.valid("param");
          const sample = sampleRefused(c, projectId);
          if (sample !== undefined) return sample;
          if (!uploadPack(deps, projectId).ok) return unknownProject(c);
          saveRealFootage(deps.db, projectId, c.req.valid("json").realFootage);
          const result = uploadPack(deps, projectId);
          return result.ok ? c.json(result.pack) : unknownProject(c);
        },
      )
      // Copy for YouTube Studio's pick: which title and thumbnail the upload carries; the A/B test tries
      // the others once the video is public.
      .put(
        "/packs/:projectId/pick",
        zValidator("param", projectParam, onInvalid),
        zValidator("json", pickBody, onInvalid),
        (c) => {
          const denied = samePage(c);
          if (denied !== undefined) return denied;
          const { projectId } = c.req.valid("param");
          const sample = sampleRefused(c, projectId);
          if (sample !== undefined) return sample;
          if (!uploadPack(deps, projectId).ok) return unknownProject(c);
          writeUploadPick(deps.db, projectId, c.req.valid("json"));
          const result = uploadPack(deps, projectId);
          return result.ok ? c.json(result.pack) : unknownProject(c);
        },
      )
      // Copy for YouTube Studio's playlist ticks: which of the channel's playlists this project
      // goes into.
      .put(
        "/packs/:projectId/playlists",
        zValidator("param", projectParam, onInvalid),
        zValidator("json", projectPlaylistsBody, onInvalid),
        (c) => {
          const denied = samePage(c);
          if (denied !== undefined) return denied;
          const { projectId } = c.req.valid("param");
          const sample = sampleRefused(c, projectId);
          if (sample !== undefined) return sample;
          if (!uploadPack(deps, projectId).ok) return unknownProject(c);
          saveProjectPlaylists(deps.db, projectId, c.req.valid("json").playlists);
          const result = uploadPack(deps, projectId);
          return result.ok ? c.json(result.pack) : unknownProject(c);
        },
      )
      .post(
        "/packs/:projectId/choose",
        zValidator("param", projectParam, onInvalid),
        zValidator("json", chooseBody, onInvalid),
        (c) => {
          const denied = samePage(c);
          if (denied !== undefined) return denied;
          const { projectId } = c.req.valid("param");
          const sample = sampleRefused(c, projectId);
          if (sample !== undefined) return sample;
          const { short } = c.req.valid("json");
          const result = uploadPack(deps, projectId);
          if (!result.ok) return unknownProject(c);
          if (packItem(result.pack, short) === undefined)
            return problem(c, {
              status: 404,
              detail: `This project has no short ${String(short)}. Reload the project page and press Copy for YouTube Studio again.`,
            });
          const queue = enqueueFill(deps.db, projectId, short ?? null, deps.clock.now());
          return c.json({ chosen: { projectId, short: short ?? null }, queue: queueView(queue) });
        },
      )
      // What waits for the extension, oldest first: each new upload dialog takes the first.
      // Every finished A/B test (Library).
      .get("/ab-results", (c) => c.json({ results: abResults(deps.db) }))
      // The YouTube videos a project's uploads became, and their A/B tests.
      .get("/videos/:projectId", zValidator("param", projectParam, onInvalid), (c) =>
        c.json({ videos: projectVideos(deps.db, c.req.valid("param").projectId) }),
      )
      // A video's link pasted in Slopify, for an upload made without the extension; an empty
      // link forgets it. The long video's link marks the project uploaded, and forgetting it
      // takes the mark off (`videos.ts`).
      .put(
        "/videos/:projectId",
        zValidator("param", projectParam, onInvalid),
        zValidator("json", videoLinkBody, onInvalid),
        (c) => {
          const wrong = samePage(c);
          if (wrong !== undefined) return wrong;
          const { projectId } = c.req.valid("param");
          const sample = sampleRefused(c, projectId);
          if (sample !== undefined) return sample;
          const { short, link } = c.req.valid("json");
          if (link.trim() === "") {
            forgetVideo(deps.db, projectId, short ?? null, deps.clock.now().toISOString());
            return c.json({ videos: projectVideos(deps.db, projectId) });
          }
          const videoId = videoIdOf(link);
          if (videoId === undefined)
            return problem(c, {
              status: 400,
              detail:
                "That isn't a YouTube video link. Copy the video's link from YouTube Studio (Details → Video link, like https://youtu.be/…) and paste it again.",
            });
          recordVideo(deps.db, projectId, short ?? null, videoId, deps.clock.now().toISOString());
          return c.json({ videos: projectVideos(deps.db, projectId) });
        },
      )
      .get("/queue", (c) => {
        const denied = samePage(c);
        if (denied !== undefined) return denied;
        return c.json({ queue: queueView(readFillQueue(deps.db, deps.clock.now())) });
      })
      .post("/queue/remove", zValidator("json", queueItemBody, onInvalid), (c) => {
        const denied = samePage(c);
        if (denied !== undefined) return denied;
        const { projectId, short } = c.req.valid("json");
        return c.json({
          queue: queueView(removeFill(deps.db, projectId, short ?? null, deps.clock.now())),
        });
      })
      // The extension's own zips, for Settings' and Copy for YouTube Studio's Download.
      .get("/extension/:file", zValidator("param", extensionParam, onInvalid), (c) => {
        const { file } = c.req.valid("param");
        const name = extensionFiles[file] ?? "";
        const path = deps.extensionDist === undefined ? undefined : join(deps.extensionDist, name);
        const stat = path === undefined ? undefined : statSync(path, { throwIfNoEntry: false });
        if (path === undefined || stat === undefined || !stat.isFile())
          return problem(c, {
            status: 404,
            detail:
              "The Slopify Studio extension isn't included in this copy of Slopify, so there is nothing to download. Update or reinstall Slopify; when running from the repository, run `npm run build` at its root, which builds the extension too.",
          });
        return c.body(Readable.toWeb(createReadStream(path)), 200, {
          "content-type": "application/zip",
          "content-length": String(stat.size),
          "content-disposition": `attachment; filename="${name}"`,
          "x-content-type-options": "nosniff",
        });
      })
      // The extension's routes.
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
      .get("/ext/pack", (c) => {
        allowOrigin(c, false);
        if (!extAllowed(c)) return refused(c);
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
      .post("/ext/filled", zValidator("json", queueItemBody, onInvalid), (c) => {
        allowOrigin(c, false);
        if (!extAllowed(c)) return refused(c);
        const { projectId, short } = c.req.valid("json");
        const left = removeFill(deps.db, projectId, short ?? null, deps.clock.now());
        return c.json({ waiting: left.length });
      })
      // Rows of Studio's Content list (title and video id), matched to projects by title so
      // uploads made by hand get their links too (`backfill.ts`).
      .post("/ext/backfill", zValidator("json", backfillBody, onInvalid), (c) => {
        allowOrigin(c, false);
        if (!extAllowed(c)) return refused(c);
        const { videos } = c.req.valid("json");
        const found = backfillVideos(deps, videos, deps.clock.now().toISOString());
        for (const video of videos)
          if (video.checks !== undefined) setChecks(deps.db, video.videoId, video.checks);
        return c.json({ found });
      })
      // The extension popup: finished projects not marked uploaded, each with its video and
      // shorts, and which of them are on YouTube already (`youtube_videos`).
      .get("/ext/ready", (c) => {
        allowOrigin(c, false);
        if (!extAllowed(c)) return refused(c);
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
      .post("/ext/upload", zValidator("json", queueItemBody, onInvalid), (c) => {
        allowOrigin(c, false);
        if (!extAllowed(c)) return refused(c);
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
      .post("/ext/upload-all", zValidator("json", z.object({ projectId: id }), onInvalid), (c) => {
        allowOrigin(c, false);
        if (!extAllowed(c)) return refused(c);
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
      })
      // One project's upload pack, for a Studio page opened for one of its uploads.
      .get("/ext/packs/:projectId", zValidator("param", projectParam, onInvalid), (c) => {
        allowOrigin(c, false);
        if (!extAllowed(c)) return refused(c);
        const result = uploadPack(deps, c.req.valid("param").projectId);
        return result.ok ? c.json(result.pack) : unknownProject(c);
      })
      // What waits for the extension on YouTube's side: the Details touches after an upload,
      // and the comments to pin once public.
      .get("/ext/tasks", (c) => {
        allowOrigin(c, false);
        if (!extAllowed(c)) return refused(c);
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
      .post("/ext/task-result", zValidator("json", taskResultBody, onInvalid), (c) => {
        allowOrigin(c, false);
        if (!extAllowed(c)) return refused(c);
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
      .get("/ext/known-videos", (c) => {
        allowOrigin(c, false);
        if (!extAllowed(c)) return refused(c);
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
      .get("/ext/recorded-videos", (c) => {
        allowOrigin(c, false);
        if (!extAllowed(c)) return refused(c);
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
      .post("/ext/gone", zValidator("json", goneBody, onInvalid), (c) => {
        allowOrigin(c, false);
        if (!extAllowed(c)) return refused(c);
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
      .post("/ext/stats", zValidator("json", statsBody, onInvalid), (c) => {
        allowOrigin(c, false);
        if (!extAllowed(c)) return refused(c);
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
      .post("/ext/video", zValidator("json", extVideoBody, onInvalid), (c) => {
        allowOrigin(c, false);
        if (!extAllowed(c)) return refused(c);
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
      .post("/ext/video/done", zValidator("json", extVideoBody, onInvalid), (c) => {
        allowOrigin(c, false);
        if (!extAllowed(c)) return refused(c);
        const { projectId, short, videoId, captionsAdded } = c.req.valid("json");
        confirmVideoUpload(deps, projectId, short ?? null, videoId, captionsAdded === true);
        return c.json({ confirmed: true });
      })
      .get("/ext/files/:projectId/:asset", zValidator("param", fileParam, onInvalid), (c) => {
        allowOrigin(c, false);
        if (!extAllowed(c)) return refused(c);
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
      })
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

function unknownProject(c: Context): Response {
  return problem(c, {
    status: 404,
    detail: "This project no longer exists. Go back to Projects and open it again.",
  });
}
