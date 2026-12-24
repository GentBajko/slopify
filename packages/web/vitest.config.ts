import { defineConfig } from "vitest/config";
import { mocked, project, resolve } from "./vitest.shared.ts";

// Most files share the modules a worker has already loaded: loading the page's code again for
// each file took longer than running the tests.
export default defineConfig({
  resolve,
  test: { ...project, name: "web", isolate: false, exclude: [...mocked, "**/node_modules/**"] },
});
