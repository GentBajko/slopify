import { defineConfig } from "vitest/config";
import { mocked, project, resolve } from "./vitest.shared.ts";

// The files that replace a module (`vi.mock`) each get modules of their own.
export default defineConfig({
  resolve,
  test: { ...project, name: "web-isolated", include: [...mocked] },
});
