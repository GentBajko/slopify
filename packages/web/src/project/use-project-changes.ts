import type { ProjectListing } from "@app/slices/admission/model.js";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { readProjectVideos, removeProject, saveProjectVideo } from "@/api";
import { useApp } from "@/app-context";
import { useToast } from "@/components/kit/toast";
import { markUploaded } from "@/home/api";
import { knownVideoLink } from "@/project/on-youtube";
import { projectReleasesKey } from "@/project/release-times";
import { keys } from "@/queries";
import { restoreProjects } from "@/routes/projects-bulk";
import { useOpenTrash } from "@/trash/open-trash";

// Marks the project uploaded or not, with Undo.
export function useUploadedMark(projectId: string, title: string) {
  const { api } = useApp();
  const notify = useToast();
  const client = useQueryClient();
  // The long video's YouTube link and the uploaded mark are one fact (`studio/videos.ts`):
  // marking not uploaded forgets the link, so its Undo saves the link again, which marks it
  // uploaded. Every place that reads either is refreshed: the title row, the YouTube section's
  // links and Release, Projects and Calendar → Releases.
  const uploaded = useMutation({
    mutationFn: async (change: {
      readonly mark: boolean;
      readonly link?: string;
    }): Promise<string | undefined> => {
      if (change.link !== undefined) {
        await saveProjectVideo(api, projectId, null, change.link);
        return undefined;
      }
      const link = change.mark
        ? undefined
        : knownVideoLink(await readProjectVideos(api, projectId).catch(() => undefined));
      await markUploaded(api, projectId, change.mark);
      return link;
    },
    onSuccess: (link, change) =>
      notify(
        change.mark
          ? `Marked uploaded: ${title}.`
          : link === undefined
            ? `${title} is back on Ready to upload.`
            : `${title} is back on Ready to upload, and its YouTube link is forgotten.`,
        "success",
        {
          label: "Undo",
          run: () =>
            uploaded.mutate(
              change.mark
                ? { mark: false }
                : link === undefined
                  ? { mark: true }
                  : { mark: true, link },
            ),
        },
      ),
    onError: (error: Error) =>
      notify(
        `${title} wasn't changed: ${error.message} Press it again under the project's status.`,
        "error",
      ),
    onSettled: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: keys.projects }),
        client.invalidateQueries({ queryKey: ["project", projectId, "youtube-videos"] }),
        client.invalidateQueries({ queryKey: projectReleasesKey(projectId) }),
        client.invalidateQueries({ queryKey: keys.studioReleases }),
      ]);
    },
  });
  return uploaded;
}

// Moves the project to the trash, with Undo, and goes back to Projects.
export function useDeleteProject(
  projectId: string,
  title: string,
  listing: ProjectListing | undefined,
  onSettled: () => void,
) {
  const { api } = useApp();
  const notify = useToast();
  const openTrash = useOpenTrash();
  const client = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: () => removeProject(api, projectId),
    onSuccess: async () => {
      notify(`Moved "${title}" to the trash.`, "success", {
        label: "Undo",
        run: () =>
          void (listing === undefined
            ? undefined
            : restoreProjects(api, client, notify, [listing], openTrash)),
      });
      await client.invalidateQueries({ queryKey: keys.projects });
      await navigate({ to: "/projects" });
    },
    onError: (error: Error) =>
      notify(`"${title}" wasn't deleted: ${error.message} Choose Delete project again.`, "error"),
    onSettled,
  });
}
