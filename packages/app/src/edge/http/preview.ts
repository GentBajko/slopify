import { basename } from "node:path";
import type { Context } from "hono";
import type { Previews } from "../../slices/storage/previews.js";
import { fileResponse } from "./byte-range.js";

// `?preview=1` on a picture's own URL answers a small copy of it for a grid
// (`slices/storage/previews.ts`). Undefined when the request asks for no preview, the file is no
// picture or no copy could be made: the caller answers with the file itself, so a grid never
// loses a picture. A saved version's record never changes its picture (`settled`), so the browser
// keeps that copy for the hour and coming back to a grid asks for nothing; any other address is
// asked again each time and answered in a word while its picture is the same.
export function previewAnswer(previews: Previews | undefined, settled: boolean) {
  return async (
    c: Context,
    projectId: string,
    file: { readonly path: string; readonly contentType: string },
  ): Promise<Response | undefined> => {
    if (previews === undefined || c.req.query("preview") !== "1") return undefined;
    if (!file.contentType.startsWith("image/")) return undefined;
    const small = await previews.of(projectId, file.path);
    if (small === undefined) return undefined;
    const etag = `"${basename(small.path, ".webp")}"`;
    const kept = {
      etag,
      "cache-control": settled ? "private, max-age=3600" : "private, no-cache",
    };
    if (c.req.header("if-none-match") === etag) return c.body(null, 304, kept);
    return fileResponse(c, small.path, small.bytes, {
      ...kept,
      "content-type": "image/webp",
      "x-content-type-options": "nosniff",
    });
  };
}
