import { platformLabels, type SocialPlatform } from "@app/slices/social/model.js";
import { type PackItem, studioUploadUrl } from "@app/slices/studio/model.js";
import type { Slot } from "@app/slices/studio/releases.js";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  chooseUploadPack,
  readStudioSettings,
  readUploadPack,
  saveProjectPlaylists,
  saveRealFootage,
  saveUploadPick,
  saveUploadSlot,
} from "@/api";
import { useApp } from "@/app-context";
import { StatusSlot, type StatusTone } from "@/components/kit/action-bar";
import { Button } from "@/components/kit/button";
import { Callout } from "@/components/kit/callout";
import { Drawer } from "@/components/kit/drawer";
import { Fold } from "@/components/kit/fold";
import { FileLink, TextLink } from "@/components/kit/link";
import { Segmented, Switch } from "@/components/kit/switch";
import { copyWithStatus } from "@/lib/clipboard";
import { useReadOnlySample } from "@/project/read-only";
import { projectReleasesKey } from "@/project/release-times";
import { keys } from "@/queries";
import { readPostPacks, socialPacksKey } from "@/social/api";
import { PostFillButton, PostPanel } from "@/social/post-panel";
import { fillBlocked } from "@/social/words";
import { ExtensionInstall } from "./extension-install";
import { studioSettingsKey } from "./settings-panel";
import { UploadDone } from "./upload-done";
import { PlaylistPicker, ReleasePicker } from "./upload-pickers.js";
import { UploadSteps } from "./upload-steps.js";
import { uploadPackKey, usePackChange } from "./use-pack-change.js";
import { studioQueueKey, WaitingForStudio } from "./waiting-for-studio.js";

// Copy for YouTube Studio: everything YouTube Studio asks for, in the order it asks, for the
// video and each short: one row per step with a done tick and a small quiet action (Copy, Open
// folder, Download), the thumbnails under the list, and last "I've uploaded it". Fill in
// YouTube Studio adds the chosen item to what waits for the paired Slopify Studio extension and
// opens Studio's upload page; unpaired, the drawer shows how to install it and the list is the
// whole flow. Slopify never uploads. On a bundled sample it only reads: nothing is saved.
export function PrepareUpload({
  projectId,
  ready,
  variant = "secondary",
  size = "default",
}: {
  readonly projectId: string;
  // A finished video is there to upload.
  readonly ready: boolean;
  // Primary where it is the item's one thing to do next; a real button either way.
  readonly variant?: "primary" | "secondary";
  readonly size?: "default" | "small";
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant={variant}
        size={size}
        disabled={!ready}
        disabledReason="Available once the video has been made"
        onClick={() => setOpen(true)}
      >
        Copy for YouTube Studio
      </Button>
      {open ? <PrepareUploadDrawer projectId={projectId} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function itemKey(item: PackItem): string {
  return item.kind === "video" ? "video" : `short-${String(item.short)}`;
}

export function PrepareUploadDrawer({
  projectId,
  onClose,
}: {
  readonly projectId: string;
  readonly onClose: () => void;
}) {
  const { api } = useApp();
  const client = useQueryClient();
  const pack = useQuery({
    queryKey: uploadPackKey(projectId),
    queryFn: () => readUploadPack(api, projectId),
  });
  // The bundled samples read only: their pack is shown and copied, nothing is saved or filled.
  const readOnly = useReadOnlySample(projectId);
  const [chosen, setChosen] = useState("video");
  const [status, setStatus] = useState<{ text: string; tone: StatusTone } | undefined>();
  // The other sites this project posts to (`slices/social`). A project that posts nowhere, or a
  // Slopify without posting, has none, and the drawer is YouTube's alone.
  const social = useQuery({
    queryKey: socialPacksKey(projectId),
    queryFn: () => readPostPacks(api, projectId),
    retry: false,
  });
  const posts = social.data?.packs ?? [];
  const [where, setWhere] = useState<"youtube" | SocialPlatform>("youtube");
  const post = posts.find((one) => one.platform === where);
  const say = (text: string, tone: StatusTone) => setStatus({ text, tone });
  const items = pack.data?.items ?? [];
  const item = items.find((one) => itemKey(one) === chosen) ?? items[0];
  // Whether an extension is paired: without one, Fill in YouTube Studio would hand the item to
  // nothing, so the drawer shows how to install it and the steps are the whole flow.
  const settings = useQuery({
    queryKey: studioSettingsKey,
    queryFn: () => readStudioSettings(api),
  });
  const paired = settings.data === undefined ? undefined : settings.data.pairing.origin !== null;
  const fill = useMutation({
    mutationFn: (target: PackItem) => chooseUploadPack(api, projectId, target.short),
    onSuccess: (waiting) => {
      client.setQueryData(studioQueueKey, waiting);
      setStatus({
        text:
          waiting.length > 1
            ? `Added; ${String(waiting.length)} uploads are waiting. Studio is opening: each upload you start there is filled with the next one, in the order under Waiting for Studio. Check everything and publish yourself.`
            : "Studio is opening. The Slopify Studio extension puts the video into its upload dialog and fills in the details. Check everything and publish yourself.",
        tone: "success",
      });
    },
    onError: (error) =>
      setStatus({
        text: `Couldn't hand this to the extension: ${error.message}`,
        tone: "error",
      }),
  });
  const footage = usePackChange({
    projectId,
    save: (real: boolean) => saveRealFootage(api, projectId, real),
    saved: "Saved. The AI use answer is updated.",
    failed: (why) =>
      `Couldn't save whether the clips are real footage: ${why} Press the switch again.`,
    say,
  });
  const playlists = usePackChange({
    projectId,
    save: (names: readonly string[]) => saveProjectPlaylists(api, projectId, names),
    saved: "Saved this project's playlists.",
    failed: (why) => `Couldn't save the playlists: ${why} Tick the playlist again.`,
    say,
  });
  const slot = usePackChange({
    projectId,
    save: (next: Slot | null) => saveUploadSlot(api, projectId, next),
    saved: "Saved the release date.",
    failed: (why) => `Couldn't change the release date: ${why} Choose it again.`,
    say,
    // The same date the YouTube section's Release block and Calendar → Releases show.
    alsoShown: [projectReleasesKey(projectId), keys.studioReleases],
  });
  const pick = usePackChange({
    projectId,
    save: (next: { readonly title: number; readonly thumbnail: number }) =>
      saveUploadPick(api, projectId, next),
    saved: "Saved what the upload uses.",
    failed: (why) => `Couldn't save the choice: ${why} Choose it again.`,
    say,
  });
  const copy = (text: string, what: string) => {
    void copyWithStatus(text, what).then(setStatus);
  };
  return (
    <Drawer
      open
      title="Copy for YouTube Studio"
      onClose={onClose}
      footer={
        post !== undefined && social.data !== undefined ? (
          <>
            {/* Until something happens, the slot says why Fill can't be pressed yet. */}
            <StatusSlot tone={status?.tone ?? "warning"} wrap={status === undefined}>
              {status?.text ?? fillBlocked(social.data.extension, post.platform)}
            </StatusSlot>
            <PostFillButton pack={post} extension={social.data.extension} say={say} />
          </>
        ) : (
          <>
            <StatusSlot tone={status?.tone ?? "info"}>{status?.text}</StatusSlot>
            {paired === false && !readOnly ? (
              <FileLink
                href={studioUploadUrl}
                target="_blank"
                rel="noopener noreferrer"
                variant="primary"
              >
                Open YouTube Studio
              </FileLink>
            ) : null}
            {/* Unpaired, there is nothing to fill with: the install fold says how to get it. */}
            {readOnly || paired === false ? null : (
              <Button
                variant="primary"
                disabled={item === undefined || fill.isPending || paired !== true}
                disabledReason={
                  settings.error !== null
                    ? `Couldn't check whether the extension is paired: ${settings.error.message} Close Copy for YouTube Studio and open it again.`
                    : "Wait for the fields to load"
                }
                onClick={() => {
                  if (item === undefined) return;
                  // Opened now, inside the click, so the browser doesn't block the new tab.
                  window.open(studioUploadUrl, "_blank", "noopener");
                  fill.mutate(item);
                }}
              >
                Fill in YouTube Studio
              </Button>
            )}
          </>
        )
      }
    >
      <p className="m-0 mb-4 max-w-[var(--measure)] text-ink">
        {readOnly
          ? "Slopify never uploads. This is the read-only sample: copy from it to see how it works, and make your own copy to post your own."
          : paired === true
            ? "Slopify never uploads. It copies each field in the order YouTube Studio asks for them; Fill in YouTube Studio types them in for you with the Slopify Studio extension. You check it and press Publish."
            : "Slopify never uploads. It copies each field in the order YouTube Studio asks for them. You paste them into Studio's upload dialog, check it and press Publish."}
      </p>
      {posts.length === 0 ? null : (
        <Segmented
          label="Where"
          value={post === undefined ? "youtube" : post.platform}
          onChange={(next) => {
            setWhere(next);
            setStatus(undefined);
          }}
          help="Each site has its own post: its words, pictures or video, and its Fill button."
          options={[
            { value: "youtube" as const, label: "YouTube" },
            ...posts.map((one) => ({ value: one.platform, label: platformLabels[one.platform] })),
          ]}
          className="mb-5 flex-wrap self-start"
        />
      )}
      {post === undefined ? null : (
        <div className="flex flex-col gap-5">
          <PostPanel key={post.platform} pack={post} say={say} />
          <Callout title="Slopify never posts.">
            {`Fill in ${platformLabels[post.platform]} hands this post to the Slopify Studio extension, which fills ${platformLabels[post.platform]}'s own post form. You check it and press Post.`}
          </Callout>
        </div>
      )}
      {post !== undefined || pack.error === null ? null : (
        <Callout tone="danger" title="The fields for YouTube Studio couldn't be read.">
          {`${pack.error.message} Close Copy for YouTube Studio and open it again.`}
        </Callout>
      )}
      {post !== undefined || pack.data === undefined ? null : (
        <div className="flex flex-col gap-5">
          {paired === false && !readOnly ? (
            <Fold summary="Install the Slopify Studio extension" state="fills Studio in for you">
              <ExtensionInstall />
            </Fold>
          ) : null}
          {items.length > 1 ? (
            <Segmented
              label="What to upload"
              value={item === undefined ? "" : itemKey(item)}
              onChange={setChosen}
              help="Each one is uploaded on its own, with its own title, description and tags."
              options={items.map((one) => ({
                value: itemKey(one),
                label: one.kind === "video" ? "Video" : `Short ${String(one.short)}`,
              }))}
              className="self-start"
            />
          ) : null}
          {pack.data.missing.length === 0 ? null : (
            <Callout tone="waiting" title="Before you upload">
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {pack.data.missing.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </Callout>
          )}
          {item === undefined ? null : (
            <UploadSteps
              key={itemKey(item)}
              projectId={projectId}
              item={item}
              footageSwitch={
                item.kind === "video" && pack.data.footage !== undefined && !readOnly ? (
                  <Switch
                    checked={footage.isPending ? footage.variables : pack.data.footage.real}
                    disabled={footage.isPending}
                    onChange={(next) => footage.mutate(next)}
                    help="Changes the AI use answer above; nothing in the video changes."
                    label={`The ${pack.data.footage.clips === 1 ? "uploaded clip is" : `${String(pack.data.footage.clips)} uploaded clips are`} real footage (filmed, not made by AI)`}
                  />
                ) : undefined
              }
              playlistPicker={
                pack.data.playlistChoices.length > 1 && !readOnly ? (
                  <PlaylistPicker
                    choices={pack.data.playlistChoices}
                    saving={playlists.isPending}
                    onPick={(names) => playlists.mutate(names)}
                  />
                ) : undefined
              }
              copy={copy}
              {...(readOnly ? {} : { onPick: (next) => pick.mutate(next) })}
              {...(readOnly
                ? {}
                : {
                    releaseLink: (
                      <TextLink
                        to="/projects/$projectId"
                        params={{ projectId }}
                        search={{ section: "youtube" }}
                        onClick={onClose}
                      >
                        Release in the project's YouTube section
                      </TextLink>
                    ),
                  })}
              slotPicker={
                item.kind !== "video" ||
                readOnly ||
                ((pack.data.slotChoices ?? []).length === 0 &&
                  pack.data.schedule === undefined) ? undefined : (
                  <ReleasePicker
                    schedule={pack.data.schedule}
                    choices={pack.data.slotChoices ?? []}
                    saving={slot.isPending}
                    onPick={(next) => slot.mutate(next)}
                  />
                )
              }
              picking={pick.isPending}
              doneKey={`slopify.upload.${projectId}.${itemKey(item)}`}
            />
          )}
          {item === undefined || readOnly ? null : (
            <UploadDone
              key={`uploaded-${itemKey(item)}`}
              projectId={projectId}
              short={item.kind === "video" ? null : (item.short ?? null)}
            />
          )}
          <WaitingForStudio say={say} />
        </div>
      )}
    </Drawer>
  );
}
