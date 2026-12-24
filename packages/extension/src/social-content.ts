import { browserApi } from "./browser.js";
import { framedVideo } from "./framed-video.js";
import type { WorkerAnswer } from "./pack.js";
import { fromBase64, postFiles } from "./social/files.js";
import type { SocialRequest } from "./social/messages.js";
import { runSocialPage } from "./social/runner.js";
import { siteFor } from "./social/sites/index.js";
import type { PostMedia, PostPack } from "./social/types.js";
import { toast } from "./ui.js";

// Runs on the sites the person allowed posting on (registered at run time by `social/grant.ts`,
// never in the manifest): X, LinkedIn, Instagram, TikTok, Reddit and Bluesky. One script for all
// six, picking the site's adapter by the page's host (`social/runner.ts` does the work).

const api = browserApi();

const send = <T>(request: SocialRequest) =>
  api.runtime.sendMessage(request) as Promise<WorkerAnswer<T>>;

// The frame is given 15 seconds to load: a page whose rules block it never hears from it.
function viaFrame(pack: PostPack, media: PostMedia): Promise<File> {
  return framedVideo(
    {
      projectId: pack.projectId,
      asset: media.file,
      filename: media.filename,
      contentType: media.contentType,
      kind: "social",
    },
    15_000,
  );
}

async function viaWorker(pack: PostPack, media: PostMedia): Promise<File> {
  const answer = await send<string>({
    type: "social-file",
    projectId: pack.projectId,
    file: media.file,
  });
  if (!answer.ok) throw new Error(answer.message);
  return fromBase64(answer.value, media);
}

const site = siteFor(location.hostname);
if (site !== undefined)
  void runSocialPage(site, document, {
    send,
    files: (pack) =>
      postFiles(pack.media, {
        viaFrame: (media) => viaFrame(pack, media),
        viaWorker: (media) => viaWorker(pack, media),
      }),
    toast,
    navigate: (url) => location.assign(url),
    href: () => location.href,
    storage: (() => {
      try {
        return sessionStorage;
      } catch {
        return undefined;
      }
    })(),
  });
