import { unlinkSync } from "node:fs";
import { expect, it } from "vitest";
import { outputPath } from "../storage/layout.js";
import { retainedOutput } from "./downloads.fake.js";
import { earlierPicture } from "./earlier-picture.js";
import type { ProjectRevision } from "./model.js";
import { mutationFixture } from "./mutation.fake.js";
import { insertManifestOutput, insertRevision, selectOutputRecord } from "./repo.js";

// Four versions, oldest first: a door, then the same red door in the last three.
async function versions() {
  const h = await mutationFixture();
  const key = "image:k1";
  const version = (id: string, parent: ProjectRevision): ProjectRevision => {
    const revision = { ...parent, id, parentId: parent.id };
    insertRevision(h.deps.db, revision);
    return revision;
  };
  const first = version("v1", h.base.revision);
  const door = retainedOutput(h.deps, first, "image", "door.png", "door", key);
  const second = version("v2", first);
  const red = retainedOutput(h.deps, second, "image", "red.png", "red door", key);
  const again = (revision: ProjectRevision): string => {
    const recordId = h.deps.ids.next();
    insertManifestOutput(h.deps.db, revision, red.row, recordId);
    selectOutputRecord(h.deps.db, revision.id, key, recordId);
    return recordId;
  };
  const third = version("v3", second);
  again(third);
  const fourth = version("v4", third);
  return { ...h, first, door, second, red, now: again(fourth) };
}

it("finds the picture this one replaced, past the versions that kept it", async () => {
  const h = await versions();
  try {
    expect(earlierPicture(h.deps, h.projectId, "v4", h.now)).toEqual({
      revisionId: "v1",
      recordId: h.door.recordId,
      prompt: null,
      savedAt: h.first.createdAt,
    });
    expect(earlierPicture(h.deps, h.projectId, "v2", h.red.recordId)?.revisionId).toBe("v1");
    expect(earlierPicture(h.deps, h.projectId, "v1", h.door.recordId)).toBeUndefined();
    expect(earlierPicture(h.deps, h.projectId, "v4", "gone")).toBeUndefined();
  } finally {
    h.close();
  }
});

it("offers none whose file is gone", async () => {
  const h = await versions();
  try {
    unlinkSync(outputPath(h.deps.paths, h.projectId, h.door.row.output.path));
    expect(earlierPicture(h.deps, h.projectId, "v4", h.now)).toBeUndefined();
  } finally {
    h.close();
  }
});
