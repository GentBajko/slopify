import { createReadStream, statSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { zValidator } from "@hono/zod-validator";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { transact } from "../../kernel/db/tx.js";
import { listProjects, projectById } from "../../slices/admission/repo.js";
import { channelById } from "../../slices/channels/repo.js";
import { readSetting, writeSetting } from "../../slices/settings/repo.js";
import { releaseCalendar } from "../../slices/studio/calendar.js";
import { type FillQueueItem, playlistUses, studioPlaylistMax } from "../../slices/studio/model.js";
import { packItem, uploadPack } from "../../slices/studio/pack.js";
import { writeUploadPick } from "../../slices/studio/pick.js";
import {
  postingPlanSchema,
  readPlan,
  readStoredPlan,
  writePlan,
} from "../../slices/studio/plan.js";
import { leadHoursMax, seriesOf } from "../../slices/studio/plan-model.js";
import {
  enqueueFill,
  type FillEntry,
  readFillQueue,
  removeFill,
} from "../../slices/studio/queue.js";
import {
  allReleases,
  freeSlots,
  lineZone,
  readLeadHours,
  releasesOf,
  setRelease,
  swapReleases,
  writeLeadHours,
} from "../../slices/studio/releases.js";
import {
  autoCommentKey,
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
import { abResults } from "../../slices/studio/stats.js";
import {
  forgetVideo,
  projectVideos,
  recordVideo,
  videoIdOf,
  videoOf,
} from "../../slices/studio/videos.js";
import { uploadedProjects } from "../../slices/uploads/repo.js";
import type { AppDeps } from "./app.js";
import { idString } from "./ids.js";
import { onInvalid, problem } from "./problem.js";
import { unknownProject } from "./refusal.js";
import { fromSlopifyPage } from "./same-page.js";
import { studioExtensionRoutes } from "./studio-extension.js";
import { projectParam, queueItemBody, releasePlanner, shortField } from "./studio-plan.js";

const id = idString;
const chooseBody = z.object({ short: z.number().int().min(1).max(99).optional() });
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
const videoLinkBody = z.object({ short: shortField, link: z.string().max(500) });
const slotBody = z.object({
  slot: z.object({ row: z.string().min(1).max(20), longAt: z.string().max(40) }).nullable(),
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
  const plan = releasePlanner(deps);
  const { sampleRefused, whoOf, planned, finishedProjects } = plan;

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
      .route("/", studioExtensionRoutes(deps, plan))
  );
}
