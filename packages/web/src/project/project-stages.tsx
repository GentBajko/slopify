import type { ProjectSummary, Stage } from "@app/slices/admission/model.js";
import type { Output } from "@app/slices/storage/model.js";
import type { ReactElement, ReactNode } from "react";
import { StageBodyFor } from "@/project/bodies";
import { ShortsBlock } from "@/project/body-shorts";
import { YoutubeBlock } from "@/project/body-youtube";
import type { SectionId } from "@/project/next-action";
import type { useNextAction } from "@/project/next-action-view";
import { NamesAheadNotice } from "@/project/pronunciation-check";
import { SectionEmpty, StageSection } from "@/project/stage-section";
import { stageName } from "@/project/summary";
import type { ProjectActions as ProjectActionRunner } from "./use-actions.js";

const isStage = (stage: Stage | undefined): stage is Stage => stage !== undefined;

// What the project makes, a section each: only the chosen one shows, and the others keep their
// editors and players as they were left.
export function ProjectStages({
  project,
  stages,
  outputs,
  selected,
  shorts,
  youtube,
  actions,
  next,
  resumable,
  revisioned,
  extra,
}: {
  readonly project: ProjectSummary;
  readonly stages: readonly Stage[];
  readonly outputs: readonly Output[];
  readonly selected: SectionId;
  // Whether the project makes Shorts, and a YouTube description.
  readonly shorts: boolean;
  readonly youtube: boolean;
  readonly actions: ProjectActionRunner;
  readonly next: ReturnType<typeof useNextAction>;
  readonly resumable: boolean;
  readonly revisioned: boolean;
  // Copy for YouTube Studio, beside the video and in the YouTube text's head.
  readonly extra: ReactNode;
}): ReactElement {
  const { config } = project;
  const inFlight = stages.some((stage) => stage.state === "running");
  const stageOf = (kind: Stage["kind"]): Stage | undefined =>
    stages.find((stage) => stage.kind === kind);
  const article = stageOf("article");
  const research = stageOf("research");
  const audio = stageOf("audio");
  const images = stageOf("images");
  const thumbnail = stageOf("thumbnail");
  const videoStage = stageOf("video");
  const documentStage = stageOf("document");
  const on = (stage: Stage | undefined) => stage !== undefined && stage.state !== "skipped";
  const busyFor = (...kinds: readonly (Stage | undefined)[]): boolean =>
    !revisioned
      ? project.status === "running" || project.status === "paused" || inFlight || actions.pending
      : actions.pending || kinds.some((stage) => stage?.state === "running");

  const sectionProps = {
    project,
    outputs,
    actions,
    next,
    resumable,
  };
  const body = (stage: Stage | undefined, companion?: Stage) =>
    stage === undefined ? null : (
      <StageBodyFor
        stage={stage}
        {...(companion === undefined || companion.state === "skipped" ? {} : { companion })}
        project={project}
        outputs={outputs}
        actions={actions}
        busy={busyFor(stage, companion)}
      />
    );
  const hasOutput = (...kinds: readonly (Stage | undefined)[]) =>
    outputs.some((output) =>
      kinds.some((stage) => stage !== undefined && output.stageKind === stage.kind),
    );
  const opens = (...kinds: readonly (Stage | undefined)[]) =>
    hasOutput(...kinds) ||
    kinds.some(
      (stage) =>
        stage !== undefined &&
        ["running", "done", "provided", "failed", "canceled"].includes(stage.state),
    );
  return (
    <>
      <StageSection
        id="article"
        title="Article"
        stages={[article, research].filter(isStage)}
        active={selected === "article"}
        {...sectionProps}
      >
        {/* The article's body says itself what it waits for, and stays mounted so a
                    new revision's text replaces the old one in place. */}
        {on(article) || on(research) ? (
          body(article, research)
        ) : (
          <SectionEmpty stage={article} project={project} name="Article" />
        )}
      </StageSection>
      <StageSection
        id="narration"
        title="Narration"
        stages={[audio].filter(isStage)}
        active={selected === "narration"}
        {...sectionProps}
      >
        {/* The cheapest moment to settle a name: the article is written, the
                      voice has not been paid for yet. */}
        <NamesAheadNotice projectId={project.id} />
        {opens(audio) ? (
          body(audio)
        ) : (
          <SectionEmpty stage={audio} project={project} name="Narration" />
        )}
      </StageSection>
      <StageSection
        id="images"
        keep
        title="Images"
        head={false}
        stages={[images, thumbnail].filter(isStage)}
        active={selected === "images"}
        {...sectionProps}
      >
        {body(images, thumbnail)}
      </StageSection>
      <StageSection
        id="video"
        title={stageName("video", config)}
        stages={[videoStage].filter(isStage)}
        active={selected === "video"}
        {...sectionProps}
        {...(extra === null ? {} : { extra })}
      >
        {body(videoStage)}
      </StageSection>
      {videoStage === undefined || !shorts ? null : (
        <StageSection
          id="shorts"
          title="Shorts"
          stages={[]}
          active={selected === "shorts"}
          {...sectionProps}
        >
          <ShortsBlock stage={videoStage} project={project} outputs={outputs} />
        </StageSection>
      )}
      {videoStage === undefined || !youtube ? null : (
        <StageSection
          id="youtube"
          keep
          title="YouTube"
          stages={[]}
          active={selected === "youtube"}
          {...sectionProps}
          {...(extra === null ? {} : { extra })}
        >
          <YoutubeBlock stage={videoStage} project={project} outputs={outputs} />
        </StageSection>
      )}
      {documentStage === undefined ? null : (
        <StageSection
          id="document"
          title="PDF"
          stages={[documentStage]}
          active={selected === "document"}
          {...sectionProps}
        >
          {opens(documentStage) ? (
            body(documentStage)
          ) : (
            <SectionEmpty stage={documentStage} project={project} name="PDF" />
          )}
        </StageSection>
      )}
    </>
  );
}
