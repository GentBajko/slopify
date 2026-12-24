import type { PackItem } from "@app/slices/studio/model.js";
import { DownloadIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useApp } from "@/app-context";
import { Button } from "@/components/kit/button";
import { FileLink } from "@/components/kit/link";
import { Lightbox, MediaFrame, MediaGrid } from "@/components/kit/media";
import { SectionHead } from "@/components/kit/section-head";
import { plural } from "@/lib/format";
// A file's download, named for what it holds and its kind ("Download video (.mp4)",
// "Download thumbnail (.jpg)"), the file's own name on hover.
export function UploadDownload({
  href,
  filename,
  what,
}: {
  readonly href: string;
  readonly filename: string;
  readonly what: string;
}) {
  const dot = filename.lastIndexOf(".");
  const kind = dot < 0 ? "" : ` (${filename.slice(dot)})`;
  return (
    <FileLink href={href} download={filename} title={filename} variant="secondary" size="small">
      <DownloadIcon aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.75} />
      {`Download ${what}${kind}`}
    </FileLink>
  );
}

// "A", "B", "C": a thumbnail as Studio's A/B Testing and this page name it.
export function letterOf(index: number): string {
  return String.fromCharCode(65 + index);
}

// The thumbnails to upload, the one the upload carries marked, each with its download.
export function UploadThumbnails({
  item,
  onPick,
  picking,
}: {
  readonly item: PackItem;
  readonly onPick:
    | ((pick: { readonly title: number; readonly thumbnail: number }) => void)
    | undefined;
  readonly picking: boolean;
}): ReactNode {
  const { api } = useApp();
  const [openThumbnail, setOpenThumbnail] = useState<number | null>(null);
  const files = item.pickable?.thumbnails ?? item.thumbnails;
  return (
    <section aria-label="Thumbnails">
      <SectionHead
        as="h3"
        kicker="Thumbnails · A/B Testing"
        title={`${plural(item.thumbnails.length, "thumbnail")}`}
        className="mb-3"
      />
      <MediaGrid label="Thumbnails to upload" density="compact">
        {files.map((file, index) => {
          const chosen = index === (item.pickable?.thumbnail ?? 0);
          return (
            <MediaFrame
              key={file.asset}
              src={`${api.origin}${file.url}`}
              alt={`Thumbnail ${letterOf(index)}`}
              title={
                chosen && item.thumbnails.length > 1
                  ? `${letterOf(index)} · upload`
                  : letterOf(index)
              }
              meta={file.filename}
              onOpen={() => setOpenThumbnail(index)}
              openLabel={`Open thumbnail ${letterOf(index)} full size`}
              actions={
                <>
                  {chosen || item.pickable === undefined || onPick === undefined ? null : (
                    <Button
                      variant="quiet"
                      size="small"
                      disabled={picking}
                      onClick={() => onPick({ title: item.pickable?.title ?? 0, thumbnail: index })}
                    >
                      Use for upload
                    </Button>
                  )}
                  <UploadDownload
                    href={`${api.origin}${file.url}`}
                    filename={file.filename}
                    what="thumbnail"
                  />
                </>
              }
            />
          );
        })}
      </MediaGrid>
      <Lightbox
        items={files.map((file, index) => ({
          src: `${api.origin}${file.url}`,
          alt: `Thumbnail ${letterOf(index)}`,
          caption: file.filename,
        }))}
        index={openThumbnail}
        onIndex={setOpenThumbnail}
        onClose={() => setOpenThumbnail(null)}
        actions={(_, index) => {
          const file = files[index];
          return file === undefined ? null : (
            <UploadDownload
              href={`${api.origin}${file.url}`}
              filename={file.filename}
              what="thumbnail"
            />
          );
        }}
      />
    </section>
  );
}
