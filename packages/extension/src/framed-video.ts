import { browserApi } from "./browser.js";
import type { VideoAnswer, VideoRequest } from "./video-frame.js";

// A video through a hidden frame of the extension's own (`video-frame.ts`), which downloads it
// from Slopify and passes the File back in one message: the worker's JSON messages can't carry
// one. `loadMs` gives up on a page whose rules block the frame, which then never answers.
export function framedVideo(
  request: Omit<VideoRequest, "type" | "id">,
  loadMs?: number,
): Promise<File> {
  const frame = document.createElement("iframe");
  frame.src = browserApi().runtime.getURL("video-frame.html");
  frame.hidden = true;
  const id = crypto.randomUUID();
  const origin = new URL(frame.src).origin;
  return new Promise<File>((resolve, reject) => {
    const timer =
      loadMs === undefined
        ? undefined
        : setTimeout(() => {
            window.removeEventListener("message", listen);
            reject(new Error("the page didn't let the extension's frame load"));
          }, loadMs);
    const listen = (event: MessageEvent): void => {
      if (event.origin !== origin || event.source !== frame.contentWindow) return;
      const data = event.data as { type?: unknown } | VideoAnswer;
      if (data.type === "slopify-video-ready") {
        frame.contentWindow?.postMessage(
          { ...request, type: "slopify-video", id } satisfies VideoRequest,
          origin,
        );
        return;
      }
      if (!("id" in data) || data.id !== id) return;
      clearTimeout(timer);
      window.removeEventListener("message", listen);
      if (data.type === "slopify-video-file") resolve(data.file);
      else reject(new Error(data.message));
    };
    window.addEventListener("message", listen);
    document.body.append(frame);
  }).finally(() => frame.remove());
}
