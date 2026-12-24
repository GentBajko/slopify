import { defineConfig } from "vitest/config";
import { mocked, project } from "./vitest.shared.js";

// The files that replace a module (`vi.mock`) each get modules of their own.
export default defineConfig({
  test: { ...project, name: "app-isolated", include: [...mocked] },
});
