import { progressOf } from "@app/kernel/runner/graph.js";
import type { ProjectSummary, Stage } from "@app/slices/admission/model.js";
import { useQuery } from "@tanstack/react-query";
import { type ReactElement, type ReactNode, useEffect, useRef } from "react";
import { useApp } from "@/app-context";
import { useCurrentChannel } from "@/channels/current";
import { BatchQueueCount } from "@/components/batch-queue";
import { useDocumentTitle } from "@/components/document-title";
import { Button } from "@/components/kit/button";
import { Workspace } from "@/components/kit/layout";
import { useToast } from "@/components/kit/toast";
import { useProjectDesignCount } from "@/designs/project-designs";
import { isSample as isBundledSample, readSample, sampleKey } from "@/onboarding/api";
import { listeningDownload } from "@/project/body-video";
import {
  type CheckpointGate,
  checkpointRevisionKey,
  checkpointStatus,
} from "@/project/checkpoint-api";
import { OpenProjectTab } from "@/project/fix-it";
import { finishedAudiobook, ProjectActions, ProjectHeader } from "@/project/header";
import { LiveBuild } from "@/project/live-build";
import { type OutdatedOutput, outdatedGroups, type SectionId } from "@/project/next-action";
import {
  NextActionButton,
  NextActionNote,
  NextChapterOffer,
  useNextAction,
} from "@/project/next-action-view";
import { projectActionList } from "@/project/project-action-list";
import {
  sectionOfSettingsTab,
  sectionTitles,
  settingsTabOf,
  shownSection,
  useSection,
} from "@/project/project-address";
import { copyProjectId, useProjectCommands } from "@/project/project-commands";
import { ProjectDialogs, useDialogs } from "@/project/project-dialogs";
import { projectFeedback } from "@/project/project-feedback";
import { ProjectOutputs } from "@/project/project-outputs";
import { fileCount } from "@/project/project-outputs-model";
import { SkeletonWorkspace } from "@/project/project-skeleton";
import { ProjectStages } from "@/project/project-stages";
import {
  EditRequestContext,
  RegenerateNowContext,
  RevisionControlContext,
} from "@/project/revision-action-context";
import type { RevisionController } from "@/project/revision-controller-types";
import { RevisionMedia } from "@/project/revision-media";
import { RebuildDrawer, useRevisionController } from "@/project/revision-workspace";
import { CostLine, ProjectStatusList, StageAnnouncements } from "@/project/run-aside";
import { RunClock, RunCostPanel } from "@/project/run-cost";
import { type YoutubeCopy, YoutubeCopyContext } from "@/project/section-copy";
import { OpenedSection } from "@/project/section-opened";
import { makesYoutubeVideo } from "@/project/sections";
import { SettingsView } from "@/project/settings-view";
import { statusRows } from "@/project/status-rows";
import { finalOutput } from "@/project/summary";
import { useProjectActions } from "@/project/use-actions";
import { useLiveProject } from "@/project/use-live";
import { useNextChapter } from "@/project/use-next-chapter";
import { useDeleteProject, useUploadedMark } from "@/project/use-project-changes";
import { useSettingsEditor } from "@/project/use-settings-editor";
import { projectQuery, projectsQuery, runCostQuery } from "@/queries";
import { useTutorialProjectStep } from "@/tutorial/context";
import { ProjectMissing } from "./project-missing.js";

export { projectSectionOf } from "@/project/project-address";

// Keep stage bodies mounted when navigating: editors and players retain their local state.
// Project identity resets the entire workspace so drafts cannot cross project boundaries.
export function ProjectRoute({
  projectId,
  openDraft,
}: {
  readonly projectId: string;
  // Opens a Create draft and shows Create: where "Make the next chapter" lands. Absent hides it.
  readonly openDraft?: ((draftId: string) => Promise<boolean>) | undefined;
}) {
  return <ProjectWorkspace key={projectId} projectId={projectId} openDraft={openDraft} />;
}

function ProjectWorkspace({
  projectId,
  openDraft,
}: {
  readonly projectId: string;
  readonly openDraft: ((draftId: string) => Promise<boolean>) | undefined;
}) {
  const { api } = useApp();
  const notify = useToast();
  const nextChapter = useNextChapter(projectId, openDraft);
  const project = useQuery(projectQuery(api, projectId));
  const runCost = useQuery({
    ...runCostQuery(api, projectId),
    // The run's clock reads the server's working time again while the project runs.
    refetchInterval: (query) =>
      project.data?.project.status === "running" && query.state.status === "success"
        ? 20_000
        : false,
  });
  // The list's row for this project: its channel and whether it was marked uploaded.
  const listing = useQuery(projectsQuery(api)).data?.projects.find((one) => one.id === projectId);
  const channels = useCurrentChannel().channels;
  const actions = useProjectActions(projectId);
  const [chosen, setChosen] = useSection(projectId);
  const dialogs = useDialogs();
  const designCount = useProjectDesignCount(projectId);
  const youtubeCopy = useRef<YoutubeCopy>({});
  const revisionId = project.data?.revisionId ?? null;
  const controller = useRevisionController(projectId, revisionId, {
    onOpenEdit: () => setChosen("settings"),
  });
  useTutorialSection(projectId, project.data?.project, setChosen);

  useLiveProject(projectId, revisionId);
  const sample = useQuery({ queryKey: sampleKey, queryFn: () => readSample(api) });
  // Any of the bundled samples: the Library of Alexandria, the audiobook or the podcast.
  const isSample = isBundledSample(sample.data, projectId);
  const gates = useQuery({
    queryKey: checkpointRevisionKey(projectId, revisionId ?? ""),
    queryFn: () => checkpointStatus(api, projectId),
    enabled: revisionId !== null,
    retry: false,
  });
  const gateRows: readonly CheckpointGate[] =
    gates.data?.ok === true ? gates.data.value.checkpoints : [];
  const outdated: readonly OutdatedOutput[] =
    controller.saved.data?.outputs
      .filter((output) => output.selected && output.state === "outdated")
      .map((output) => ({ workKey: output.workKey, role: output.output.role })) ?? [];
  const summary = project.data?.project;
  const stages = project.data?.stages ?? [];
  const outputs = project.data?.outputs ?? [];
  // A finished video downloads from the title row; Copy for YouTube Studio is for a video
  // made for YouTube, and any other video keeps its downloads only.
  const videoReady = outputs.some((output) => output.role === "video");
  const uploadReady =
    summary !== undefined && videoReady && makesYoutubeVideo(summary.config, outputs);
  const openSection = (section: SectionId) => setChosen(section);
  const next = useNextAction({
    project: summary ?? placeholderProject,
    stages,
    resumable: project.data?.resumable ?? false,
    holding: project.data?.holding ?? [],
    sample: isSample,
    gates: gateRows,
    outdated,
    waits: runCost.data?.waits ?? [],
    videoReady,
    listening: summary === undefined ? undefined : listeningDownload(summary, outputs),
    actions,
    controller,
    openSection,
  });

  useSettingsEditor(chosen === "settings" || chosen === "checkpoints", controller);
  const title = summary?.title ?? "";
  const uploaded = useUploadedMark(projectId, title);
  const remove = useDeleteProject(projectId, title, listing, () => dialogs.close("delete"));

  const inFlight = stages.some((stage) => stage.state === "running");
  const running = summary?.status === "running";
  // The browser tab names the project and, once one is picked, its section.
  useDocumentTitle(
    title === "" ? undefined : chosen === undefined ? title : `${title} · ${sectionTitles[chosen]}`,
  );

  const groups = outdatedGroups(outdated);
  useProjectCommands({
    projectId,
    summary,
    stages: project.data?.stages,
    next,
    controller,
    actions,
    groups,
    sample: isSample,
    uploadReady,
    openSection: setChosen,
    openDialog: dialogs.open,
  });

  if (project.error !== null && project.data === undefined) {
    return (
      <ProjectMissing
        projectId={projectId}
        error={project.error}
        retry={() => void project.refetch()}
        retrying={project.isFetching}
      />
    );
  }
  if (project.data === undefined || summary === undefined) {
    return <SkeletonWorkspace />;
  }

  const stageOf = (kind: Stage["kind"]): Stage | undefined =>
    stages.find((stage) => stage.kind === kind);
  const videoStage = stageOf("video");
  const config = summary.config;
  const shortsShown =
    videoStage !== undefined &&
    (config.shorts?.enabled === true ||
      outputs.some((output) => output.role === "short_video" || output.role === "shorts"));
  const youtubeShown =
    videoStage !== undefined &&
    (config.youtubeDescription === true ||
      outputs.some((output) => output.role === "youtube_description"));
  const progressShown = summary.status === "running" || summary.status === "paused" || inFlight;
  const outdatedIn = (section: SectionId): number =>
    groups.filter((group) => group.section === section).reduce((sum, one) => sum + one.count, 0);
  const rows = statusRows({
    stages,
    outputs,
    project: summary,
    resumable: project.data.resumable,
    holding: project.data.holding,
    now: Date.now(),
    shorts: shortsShown,
    youtube: youtubeShown,
    outdated: outdatedIn,
    files: fileCount({ config, stages, outputs }),
  });
  const { selected, suggested } = shownSection(chosen, next.next, stages, rows);
  const settingsTab = settingsTabOf[selected];
  const projectActions = projectActionList({
    listing,
    sample: isSample,
    uploadReady,
    running,
    outdated: groups.length > 0,
    revisioned: revisionId !== null,
    channelCount: channels.length,
    designCount,
    pending: actions.pending,
    controller,
    markUploaded: (mark) => uploaded.mutate({ mark }),
    openDialog: dialogs.open,
  });
  const feedback = projectFeedback(actions, controller, settingsTab !== undefined);
  const channel =
    channels.length < 2 || listing === undefined
      ? undefined
      : channels.find((one) => one.id === listing.channelId)?.name;
  const chapter = nextChapter !== undefined && finishedAudiobook(summary) ? nextChapter : undefined;
  // Copy for YouTube Studio, beside the video and in the YouTube text's head.
  const studio = uploadReady ? (
    <Button variant="secondary" size="small" onClick={() => dialogs.open("upload")}>
      Copy for YouTube Studio
    </Button>
  ) : null;
  return (
    <ProjectContexts
      projectId={projectId}
      revisionId={revisionId}
      controller={controller}
      openSection={setChosen}
    >
      <YoutubeCopyContext value={youtubeCopy}>
        <div className="sl-project">
          <div data-tour="project-controls">
            <ProjectHeader
              project={summary}
              progress={progressOf(stages)}
              stages={stages}
              holding={project.data.holding}
              channel={channel}
              uploadedAt={isSample ? null : listing?.uploadedAt}
              primary={<NextActionButton state={next} />}
              editing={settingsTab !== undefined}
              unsaved={controller.unsaved}
              // Pressed again, it closes the settings onto the section the page opens on.
              onEdit={() => setChosen(settingsTab === undefined ? "settings" : suggested)}
              clock={
                <RunClock
                  cost={runCost.data}
                  status={summary.status}
                  measuredAt={runCost.dataUpdatedAt}
                />
              }
            />
            <NextActionNote state={next} feedback={feedback} />
          </div>
          <StageAnnouncements stages={stages} />
          <Workspace
            asideLabel="Project status"
            aside={
              <>
                <ProjectStatusList rows={rows} projectId={projectId} selected={selected} />
                <CostLine
                  cost={runCost.data}
                  running={running}
                  projectId={projectId}
                  breakdownShown={selected === "cost"}
                />
                {chapter === undefined ? null : (
                  <NextChapterOffer
                    nextChapter={chapter}
                    primary={next.next?.action === undefined}
                  />
                )}
                <BatchQueueCount projectId={projectId} />
                <ProjectActions actions={projectActions} />
              </>
            }
          >
            <ProjectStages
              project={summary}
              stages={stages}
              outputs={outputs}
              selected={selected}
              shorts={shortsShown}
              youtube={youtubeShown}
              actions={actions}
              next={next}
              resumable={project.data.resumable}
              revisioned={revisionId !== null}
              extra={studio}
            />
            <View id="outputs" title="All files" selected={selected}>
              <ProjectOutputs
                projectId={projectId}
                revisionId={revisionId}
                config={config}
                stages={stages}
                outputs={outputs}
                controller={controller}
              />
            </View>
            <View id="cost" title="Cost" selected={selected}>
              <RunCostPanel projectId={projectId} />
            </View>
            {progressShown ? (
              <View id="live" title="Progress" selected={selected}>
                {selected === "live" ? (
                  <LiveBuild
                    project={summary}
                    revisionId={revisionId}
                    stages={stages}
                    outputs={outputs}
                    resumable={project.data.resumable}
                    holding={project.data.holding}
                    outdated={outdatedIn}
                  />
                ) : null}
              </View>
            ) : null}
            <SettingsView
              shown={settingsTab !== undefined}
              tab={settingsTab ?? "settings"}
              opening={selected === "checkpoints" ? "checks" : undefined}
              onTab={(tab) => setChosen(sectionOfSettingsTab[tab])}
              controller={controller}
              projectId={projectId}
              project={summary}
              revisionId={revisionId}
              stages={stages}
              sample={isSample || sample.isPending}
              onCopyId={() => copyProjectId(projectId, notify)}
            />
          </Workspace>
        </div>
      </YoutubeCopyContext>
      <RebuildDrawer controller={controller} />
      <ProjectDialogs
        project={summary}
        revisionId={revisionId}
        dialogs={dialogs}
        pending={actions.pending}
        onCancelRun={() => actions.run({ kind: "cancel" })}
        deleting={remove.isPending}
        onDelete={() => remove.mutate()}
      />
    </ProjectContexts>
  );
}

// The guided tour's last step points at the download, which sits in the finished file's section.
function useTutorialSection(
  projectId: string,
  project: ProjectSummary | undefined,
  openSection: (section: SectionId) => void,
): void {
  const tutorialStep = useTutorialProjectStep(projectId);
  const appliedTutorial = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (tutorialStep === undefined) {
      appliedTutorial.current = undefined;
      return;
    }
    if (project === undefined || appliedTutorial.current === tutorialStep) return;
    appliedTutorial.current = tutorialStep;
    if (tutorialStep === "download")
      openSection(finalOutput(project.config) === "article" ? "article" : "video");
  }, [tutorialStep, project, openSection]);
}

// What the sections and their editors read of the page they sit in. While a change is being
// saved or reviewed, nothing below may start another.
function ProjectContexts({
  projectId,
  revisionId,
  controller,
  openSection,
  children,
}: {
  readonly projectId: string;
  readonly revisionId: string | null;
  readonly controller: RevisionController;
  readonly openSection: (section: SectionId) => void;
  readonly children: ReactNode;
}): ReactElement {
  const held = controller.pending || controller.preview !== undefined;
  return (
    <RevisionMedia projectId={projectId} revisionId={revisionId}>
      <RevisionControlContext value={revisionId !== null}>
        <OpenProjectTab value={(tab) => openSection(tab === "edit" ? "settings" : "article")}>
          <EditRequestContext value={held ? undefined : controller.requestEdit}>
            <RegenerateNowContext value={held ? undefined : controller.regenerateNow}>
              {children}
            </RegenerateNowContext>
          </EditRequestContext>
        </OpenProjectTab>
      </RevisionControlContext>
    </RevisionMedia>
  );
}

// A view of the main column that is not a stage: All files, the cost, the run's progress.
function View({
  id,
  title,
  selected,
  children,
}: {
  readonly id: SectionId;
  readonly title: string;
  readonly selected: SectionId;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <section hidden={selected !== id} aria-label={title} className="flex min-w-0 flex-col gap-3">
      <h2 className="sl-section-head__title m-0">{title}</h2>
      <OpenedSection active={selected === id}>{children}</OpenedSection>
    </section>
  );
}

const placeholderProject = {
  id: "",
  title: "",
  format: "16:9",
  status: "pending",
  createdAt: "",
  config: { sources: {} },
} as unknown as ProjectSummary;
