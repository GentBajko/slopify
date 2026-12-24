import type { Stage } from "@app/slices/admission/model.js";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";
import { type SectionId, sectionForStage } from "@/project/next-action";
import type { useNextAction } from "@/project/next-action-view";
import type { SettingsTab } from "@/project/settings-view";
import { suggestedStage } from "@/project/workspace";

// The section open on a project page is its address (`?section=images`): it survives a reload,
// opens in a new tab, and Back returns to the section before. "outputs" is All files, "live"
// the run's Progress, "checkpoints" and "history" the settings view's Pauses and checks and
// Versions; the old words stay so old links keep working.
const sectionIds: readonly SectionId[] = [
  "outputs",
  "article",
  "narration",
  "images",
  "video",
  "shorts",
  "youtube",
  "document",
  "cost",
  "live",
  "settings",
  "history",
  "checkpoints",
];

export function projectSectionOf(value: unknown): SectionId | undefined {
  return sectionIds.find((id) => id === value);
}

export const sectionTitles: Readonly<Record<SectionId, string>> = {
  outputs: "All files",
  article: "Article",
  narration: "Narration",
  images: "Images",
  video: "Video",
  shorts: "Shorts",
  youtube: "YouTube",
  document: "PDF",
  cost: "Cost",
  live: "Progress",
  settings: "Settings",
  history: "Versions",
  checkpoints: "Pauses and checks",
};

// The settings view's tabs, by the address that opens each: Pauses and checks is a section of
// the settings.
export const settingsTabOf: Readonly<Partial<Record<SectionId, SettingsTab>>> = {
  settings: "settings",
  checkpoints: "settings",
  history: "versions",
};
export const sectionOfSettingsTab: Readonly<Record<SettingsTab, SectionId>> = {
  settings: "settings",
  versions: "history",
};

// The section in the page's address, and opening another: a step Back returns from. The page
// keeps its scroll.
export function useSection(
  projectId: string,
): readonly [SectionId | undefined, (section: SectionId) => void] {
  const navigate = useNavigate();
  const chosen = projectSectionOf(
    useLocation({ select: (location) => (location.search as { section?: unknown }).section }),
  );
  const setChosen = useCallback(
    (section: SectionId) => {
      void navigate({
        to: "/projects/$projectId",
        params: { projectId },
        search: { section },
        resetScroll: false,
      });
    },
    [navigate, projectId],
  );
  return [chosen, setChosen];
}

// The section the page shows, and the one it opens on by itself.
export function shownSection(
  chosen: SectionId | undefined,
  next: ReturnType<typeof useNextAction>["next"],
  stages: readonly Stage[],
  rows: readonly { readonly id: SectionId }[],
): { readonly selected: SectionId; readonly suggested: SectionId } {
  const views: readonly SectionId[] = ["cost", "settings", "checkpoints", "history"];
  const reachable = (id: SectionId | undefined): boolean =>
    id !== undefined && (views.includes(id) || rows.some((row) => row.id === id));
  // The page opens where the next action points (the failed step, the held review, the
  // outdated images), else on the stage the run is at: a finished video opens on its Video,
  // with the player, its downloads and Copy description in the first screen.
  const situation = next?.situation;
  const suggested: SectionId =
    next?.section !== undefined && situation !== "done" && situation !== "running"
      ? next.section
      : sectionForStage(suggestedStage(stages));
  const selected: SectionId =
    chosen !== undefined && reachable(chosen)
      ? chosen
      : reachable(suggested)
        ? suggested
        : (rows[0]?.id ?? "outputs");
  return { selected, suggested };
}
