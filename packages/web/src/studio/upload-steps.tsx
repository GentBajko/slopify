import { type PackItem, type StudioStep, studioSteps, tagsLine } from "@app/slices/studio/model.js";
import { youtubeTitleProblem } from "@app/slices/youtube/model.js";
import { CopyIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useApp } from "@/app-context";
import { Button } from "@/components/kit/button";
import { Checkbox, HelpLine } from "@/components/kit/field";
import { helpScope } from "@/components/kit/info-tip";
import { List, ListRow } from "@/components/kit/list-row";
import { OpenFolder } from "@/project/open-folder";
import { slotTime } from "./slot-time.js";
import { letterOf, UploadDownload, UploadThumbnails } from "./upload-thumbnails.js";

const stepLabels: Readonly<Record<StudioStep, string>> = {
  video: "Video file",
  title: "Title",
  description: "Description",
  thumbnails: "Thumbnail",
  playlist: "Playlist",
  audience: "Audience",
  altered: "AI use (under Show more)",
  tags: "Tags (under Show more)",
  schedule: "Release (Visibility step)",
};

function readDone(key: string): readonly string[] {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? "[]") as unknown;
    return Array.isArray(stored) ? stored.filter((one) => typeof one === "string") : [];
  } catch {
    return [];
  }
}

export function UploadSteps({
  projectId,
  item,
  footageSwitch,
  playlistPicker,
  copy,
  onPick,
  picking,
  slotPicker,
  releaseLink,
  doneKey,
}: {
  readonly projectId: string;
  readonly item: PackItem;
  // The AI use step's "real footage" switch, for a video with uploaded clips.
  readonly footageSwitch?: ReactNode;
  // The channel's playlists to tick for this project, when it has more than one.
  readonly playlistPicker?: ReactNode;
  readonly copy: (text: string, what: string) => void;
  // Which title and thumbnail the upload carries (indexes in the project's own order); absent
  // where nothing may be saved (the sample), which shows the pick without changing it.
  readonly onPick?: (pick: { readonly title: number; readonly thumbnail: number }) => void;
  readonly picking: boolean;
  // The posting plan's free times for the video's release (the shorts follow it).
  readonly slotPicker?: ReactNode;
  // Where the release date is set when it has none: the project's YouTube section. Absent on
  // the sample, which has no date and can't be given one.
  readonly releaseLink?: ReactNode;
  // Where this browser remembers the ticks; a tick is a note to self, not project state.
  readonly doneKey: string;
}) {
  const { api } = useApp();
  const [done, setDone] = useState<readonly string[]>(() => readDone(doneKey));
  const remember = (next: readonly string[]) => {
    setDone(next);
    try {
      localStorage.setItem(doneKey, JSON.stringify(next));
    } catch {
      // Not remembered in this browser; the tick still shows until the drawer closes.
    }
  };
  const tick = (step: StudioStep, on: boolean) =>
    remember(on ? [...done, step] : done.filter((one) => one !== step));
  // Shorts have no thumbnail step: Studio picks a frame of a short.
  const steps = studioSteps.filter((step) => step !== "thumbnails" || item.kind === "video");
  const ticked = steps.filter((step) => done.includes(step)).length;
  // Copy only where there is something to copy; the row says when there isn't.
  const copyAction = (step: StudioStep) => {
    const text = copyTextOf(item, step);
    if (text === "") return undefined;
    return (
      <Button
        variant="quiet"
        size="small"
        aria-label={`Copy ${stepLabels[step].toLowerCase()}`}
        onClick={() => copy(text, stepLabels[step].toLowerCase())}
      >
        <CopyIcon aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.75} />
        Copy
      </Button>
    );
  };
  const contentOf = (step: StudioStep): { value: ReactNode; actions?: ReactNode } => {
    switch (step) {
      case "video":
        return item.video === null
          ? { value: <span className="text-ink-3">Not made yet.</span> }
          : {
              value: item.video.filename,
              actions: (
                <>
                  <UploadDownload
                    href={`${api.origin}${item.video.url}`}
                    filename={item.video.filename}
                    what={item.kind === "video" ? "video" : "short"}
                  />
                  {/* The one Open folder: the thumbnails are in the same folder. */}
                  <OpenFolder projectId={projectId} asset={item.video.asset} size="small" />
                </>
              ),
            };
      case "thumbnails":
        return item.thumbnails.length === 0
          ? { value: <span className="text-ink-3">None made.</span> }
          : {
              value:
                item.thumbnails.length > 1
                  ? `${letterOf(item.pickable?.thumbnail ?? 0)} under Thumbnail (choose below). The A/B test tries all ${String(item.thumbnails.length)} once the video is public.`
                  : (item.thumbnails[0]?.filename ?? ""),
            };
      case "audience":
        return { value: "No, it's not made for kids" };
      case "altered":
        return {
          value: (
            <span className="flex flex-col gap-1">
              <span className="font-semibold">{item.alteredContent.altered ? "Yes" : "No"}</span>
              <span className="text-ink-2">{item.alteredContent.why}</span>
              {footageSwitch}
            </span>
          ),
        };
      case "description":
        return {
          value:
            item.chapterNotice === undefined ? (
              copyTextOf(item, step) || <span className="text-ink-3">Not written yet.</span>
            ) : (
              <span className="flex flex-col gap-1">
                <span>{item.description}</span>
                <span className="text-waiting">{item.chapterNotice}</span>
              </span>
            ),
          actions: copyAction(step),
        };
      case "title":
        return item.titles.length === 0 || item.pickable === undefined || onPick === undefined
          ? {
              value: (
                <span className="flex flex-col gap-1">
                  <span>{copyTextOf(item, step)}</span>
                  <TitleProblem title={item.title} />
                </span>
              ),
              actions: copyAction(step),
            }
          : {
              value: (
                <span className="flex flex-col gap-1">
                  <TitleProblem title={item.title} />
                  <span
                    role="radiogroup"
                    aria-label="Title the upload uses"
                    className="flex flex-col gap-1"
                  >
                    {item.pickable.titles.map((one, index) => (
                      <label key={one} className="flex min-h-8 items-center gap-2">
                        <input
                          type="radio"
                          name={`upload-title-${projectId}`}
                          className="size-4 accent-[var(--color-accent)]"
                          checked={index === item.pickable?.title}
                          disabled={picking}
                          onChange={() =>
                            onPick({ title: index, thumbnail: item.pickable?.thumbnail ?? 0 })
                          }
                        />
                        {one}
                      </label>
                    ))}
                  </span>
                  <span className="text-ink-2">
                    The upload uses the chosen title; the A/B test tries the others beside it once
                    the video is public.
                  </span>
                </span>
              ),
              actions: (
                <>
                  {copyAction(step)}
                  <Button
                    variant="quiet"
                    size="small"
                    aria-label="Copy the other titles"
                    onClick={() => copy(item.titles.join("\n"), "other titles")}
                  >
                    <CopyIcon aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.75} />
                    Copy others
                  </Button>
                </>
              ),
            };
      case "schedule":
        return {
          value: (
            <span className="flex flex-col gap-1">
              {slotPicker}
              <span className="text-ink-2">
                {item.scheduleAt === undefined ? (
                  releaseLink === undefined ? (
                    "No date: the sample isn't on YouTube and can't be. Your own copy takes one."
                  ) : (
                    <>No date yet. Set one under {releaseLink}, or pick it in Studio yourself.</>
                  )
                ) : (
                  `Goes public ${slotTime(item.scheduleAt)}, your time. In Studio's Visibility step pick Schedule and enter it; the Slopify Studio extension types it in for you.`
                )}
              </span>
            </span>
          ),
        };
      case "playlist":
        return {
          value:
            playlistPicker ??
            (item.playlists.length > 0 ? (
              item.playlists.join(", ")
            ) : (
              <span className="text-ink-3">None set (Settings → YouTube Studio and posting).</span>
            )),
          actions: copyAction(step),
        };
      default:
        return {
          value: copyTextOf(item, step) || <span className="text-ink-3">Not written yet.</span>,
          actions: copyAction(step),
        };
    }
  };
  return (
    <div className="flex flex-col gap-5">
      <section aria-label="In the order Studio asks" {...helpScope}>
        <div className="flex items-center gap-1">
          <div className="sl-kicker">In the order Studio asks</div>
          <span className="flex-1" />
          <label className="flex min-h-8 cursor-pointer items-center gap-2 text-small text-ink-2">
            <Checkbox
              checked={ticked === steps.length}
              ref={(box) => {
                if (box !== null) box.indeterminate = ticked > 0 && ticked < steps.length;
              }}
              onChange={(event) => remember(event.currentTarget.checked ? [...steps] : [])}
              className="shrink-0"
            />
            Select all
          </label>
        </div>
        <HelpLine className="mb-2">
          Tick each step as you go. The ticks are a note to yourself, kept in this browser only.
        </HelpLine>
        <List label="Upload steps" className="sl-list--wrap-actions">
          {steps.map((step) => {
            const { value, actions } = contentOf(step);
            return (
              <ListRow
                key={step}
                className="items-start"
                lead={
                  <Checkbox
                    checked={done.includes(step)}
                    onChange={(event) => tick(step, event.currentTarget.checked)}
                    className="mt-1 shrink-0 self-start"
                    aria-label={`${stepLabels[step]} done`}
                  />
                }
                title={stepLabels[step]}
                meta={
                  <span className="line-clamp-4 whitespace-pre-wrap break-words text-ink">
                    {value}
                  </span>
                }
                actions={actions}
              />
            );
          })}
        </List>
      </section>
      {item.thumbnails.length === 0 ? null : (
        <UploadThumbnails item={item} onPick={onPick} picking={picking} />
      )}
    </div>
  );
}

function copyTextOf(item: PackItem, step: StudioStep): string {
  switch (step) {
    case "title":
      return item.title;
    case "description":
      return item.description;
    case "tags":
      return tagsLine(item.tags);
    case "playlist":
      return item.playlists.join(", ");
    default:
      return "";
  }
}

// Why YouTube would refuse the title the upload carries, and where to change it.
function TitleProblem({ title }: { readonly title: string }): ReactNode {
  const problem = youtubeTitleProblem(title);
  return problem === undefined ? null : (
    <span role="alert" className="text-danger">
      {`${problem} Change it under Other titles in the project's YouTube section, or rename the project, then open Copy for YouTube Studio again.`}
    </span>
  );
}
