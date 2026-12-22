import type { RevisionView } from "@app/slices/revisions/model.js";
import type { Output } from "@app/slices/storage/model.js";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { output } from "@/routes/project-fixtures";
import { jsonAnswer, renderApp, testDeps } from "@/test-app";
import { ClipAudition } from "./review-clip-audition.js";
import { TileMore } from "./review-image-actions.js";
import { YouTubePreview } from "./review-youtube-preview.js";
import { EditRequestContext } from "./revision-action-context.js";
import { revisionView } from "./revision-fixture.js";
import { RevisionMedia } from "./revision-media.js";

afterEach(cleanup);

function viewWith(id: string, parentId: string | null, image: Output): RevisionView {
  const base = revisionView(id);
  return {
    ...base,
    revision: { ...base.revision, parentId },
    outputs: [
      {
        recordId: `${id}-${image.id}`,
        publicationId: null,
        selected: true,
        available: true,
        slot: "image:k1",
        workKey: "image:k1",
        assetId: image.id,
        output: image,
        fingerprint: image.id,
        state: "ready",
      },
    ],
  };
}

const now = output("image", "images", { id: "o-new", meta: { index: 1, prompt: "A red door" } });

function mount(requestEdit = vi.fn()) {
  renderApp(
    <RevisionMedia projectId="p1" revisionId="r2">
      <EditRequestContext value={requestEdit}>
        <TileMore
          output={now}
          name="image 1"
          aspect="landscape"
          replaceable
          disabled={false}
          onDelete={() => undefined}
        />
      </EditRequestContext>
    </RevisionMedia>,
    testDeps({
      "GET /api/projects/p1/revisions/r2": jsonAnswer({ view: viewWith("r2", "r1", now) }),
      "GET /api/projects/p1/revisions/r2/earlier-picture/r2-o-new": jsonAnswer({
        earlier: {
          revisionId: "r1",
          recordId: "r1-o-old",
          prompt: "A door",
          savedAt: "2026-09-20T10:00:00.000Z",
        },
      }),
    }),
  );
  return requestEdit;
}

async function choose(item: string, name = "image 1"): Promise<void> {
  await userEvent.click(await screen.findByRole("button", { name: `More for ${name}` }));
  await userEvent.click(await screen.findByRole("menuitem", { name: item }));
}

it("shows an image beside the version it replaced, each with its prompt", async () => {
  mount();
  await choose("Compare with previous");
  const dialog = await screen.findByRole("dialog", { name: "Image 1: before and now" });
  expect(await within(dialog).findByText("Prompt: A door")).toBeDefined();
  expect(within(dialog).getByText("Prompt: A red door")).toBeDefined();
  expect(within(dialog).getByAltText("Image 1, previous version").getAttribute("src")).toMatch(
    /\/files\/p1\/revisions\/r1\/r1-o-old$/,
  );
});

it("offers no comparison where no earlier version is saved, and no More with nothing in it", async () => {
  const first = viewWith("r1", null, now);
  renderApp(
    <RevisionMedia projectId="p1" revisionId="r1">
      <EditRequestContext value={vi.fn()}>
        <TileMore
          output={now}
          name="image 1"
          aspect="landscape"
          replaceable
          disabled={false}
          onDelete={() => undefined}
        />
        <TileMore
          output={now}
          name="card 1"
          aspect="landscape"
          replaceable={false}
          disabled={false}
        />
      </EditRequestContext>
    </RevisionMedia>,
    testDeps({ "GET /api/projects/p1/revisions/r1": jsonAnswer({ view: first }) }),
  );
  await userEvent.click(await screen.findByRole("button", { name: "More for image 1" }));
  expect(await screen.findByRole("menuitem", { name: "Replace with my file" })).toBeDefined();
  expect(screen.queryByRole("menuitem", { name: "Compare with previous" })).toBeNull();
  // A card's More would hold only the comparison: with nothing to compare it is not there.
  expect(screen.queryByRole("button", { name: "More for card 1" })).toBeNull();
});

it("keeps More, its replacement greyed, and looks nothing up while the settings are opening", async () => {
  const looked = vi.fn(jsonAnswer({ earlier: null }));
  renderApp(
    <RevisionMedia projectId="p1" revisionId="r2">
      <EditRequestContext value={undefined}>
        <TileMore output={now} name="image 1" aspect="landscape" replaceable disabled={false} />
      </EditRequestContext>
    </RevisionMedia>,
    testDeps({
      "GET /api/projects/p1/revisions/r2": jsonAnswer({ view: viewWith("r2", "r1", now) }),
      "GET /api/projects/p1/revisions/r2/earlier-picture/r2-o-new": looked,
    }),
  );
  const more = await screen.findByRole("button", { name: "More for image 1" });
  expect(looked).not.toHaveBeenCalled();
  await userEvent.click(more);
  const replace = await screen.findByRole("menuitem", { name: "Replace with my file" });
  expect(replace.getAttribute("aria-disabled")).toBe("true");
});

it("opens Edit project at the image to replace it with a file", async () => {
  const requestEdit = mount();
  await choose("Replace with my file");
  expect(requestEdit).toHaveBeenCalledWith(expect.objectContaining({ section: "images" }));
});

it("opens Edit project at a drawn thumbnail's own field to replace it with a file", async () => {
  const thumbnail = output("thumbnail", "thumbnail", { id: "o-t2", meta: { index: 2 } });
  const base = revisionView("r2");
  const view: RevisionView = {
    ...base,
    outputs: [
      {
        recordId: "r2-o-t2",
        publicationId: null,
        selected: true,
        available: true,
        slot: "thumbnail:image:2",
        workKey: "thumbnail:image:2",
        assetId: thumbnail.id,
        output: thumbnail,
        fingerprint: thumbnail.id,
        state: "ready",
      },
    ],
  };
  const requestEdit = vi.fn();
  renderApp(
    <RevisionMedia projectId="p1" revisionId="r2">
      <EditRequestContext value={requestEdit}>
        <TileMore
          output={thumbnail}
          name="thumbnail 2"
          aspect="landscape"
          replaceable
          disabled={false}
        />
      </EditRequestContext>
    </RevisionMedia>,
    testDeps({ "GET /api/projects/p1/revisions/r2": jsonAnswer({ view }) }),
  );
  await choose("Replace with my file", "thumbnail 2");
  expect(requestEdit).toHaveBeenCalledWith(expect.objectContaining({ section: "images" }));
});

it("plays a short's clip, and its last seconds, from the finished video", async () => {
  const play = vi.fn();
  renderApp(
    <ClipAudition
      audition={{ element: null, play, stop: () => {}, playing: undefined }}
      clip={{ number: 2, start: 30, end: 90 }}
    />,
    testDeps({}),
  );
  await userEvent.click(screen.getByRole("button", { name: "Play short 2" }));
  expect(play).toHaveBeenCalledWith(30, 90, "short-2");
  await userEvent.click(screen.getByRole("button", { name: "Hear the ending of short 2" }));
  expect(play).toHaveBeenLastCalledWith(84, 90, "short-2-end");
});

it("shows a thumbnail the size YouTube shows it, with the length and title, and flags one too big for Studio", async () => {
  const big = output("thumbnail", "thumbnail", {
    id: "o-thumb",
    bytes: 60 * 1024 * 1024,
    meta: { index: 1 },
  });
  renderApp(
    <YouTubePreview
      open
      onClose={() => undefined}
      thumbnails={[big]}
      title="Why rope holds"
      durationMs={754_000}
      portrait={false}
    />,
    testDeps({}),
  );
  await screen.findByRole("dialog", { name: "The thumbnail on YouTube" });
  expect(screen.getAllByText("Why rope holds")).toHaveLength(2);
  expect(screen.getAllByText("12:34")).toHaveLength(2);
  expect(screen.getByRole("alert").textContent).toContain("up to 50 MB");
});
