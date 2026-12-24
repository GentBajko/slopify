import { describe, expect, it } from "vitest";
import { stage } from "@/routes/project-fixtures";
import { sectionLead, sectionOf, sectionsOf, shownStage } from "./sections";

describe("the project page's sections", () => {
  it("files research under Article and the thumbnail under Images", () => {
    expect(sectionOf("research")).toBe("article");
    expect(sectionOf("thumbnail")).toBe("images");
    expect(sectionOf("audio")).toBe("audio");
    const sections = sectionsOf([
      stage("research", "done"),
      stage("article", "done"),
      stage("audio", "done"),
      stage("images", "done"),
      stage("thumbnail", "skipped"),
      stage("video", "done"),
      stage("document", "skipped"),
    ]);
    expect(sections.map((one) => one.kind)).toEqual([
      "article",
      "audio",
      "images",
      "video",
      "document",
    ]);
    expect(sections[0]?.companion?.kind).toBe("research");
    // A companion switched off is not carried at all.
    expect(sections[2]?.companion).toBeUndefined();
  });

  it("lets a companion that needs the reader speak for its section", () => {
    const article = stage("article", "pending");
    for (const state of ["running", "failed", "canceled"] as const) {
      const research = stage("research", state);
      expect(shownStage({ kind: "article", stage: article, companion: research })).toBe(research);
    }
    const research = stage("research", "done");
    expect(shownStage({ kind: "article", stage: article, companion: research })).toBe(article);
    // The section's own failure comes first.
    const failed = stage("images", "failed");
    expect(
      shownStage({ kind: "images", stage: failed, companion: stage("thumbnail", "failed") }),
    ).toBe(failed);
  });

  it("names the section after the thumbnail when Images is off", () => {
    const section = {
      kind: "images" as const,
      stage: stage("images", "skipped"),
      companion: stage("thumbnail", "done"),
    };
    expect(sectionLead(section)).toBe("thumbnail");
  });
});
