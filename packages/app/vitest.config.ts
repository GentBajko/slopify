import { defineConfig } from "vitest/config";
import { mocked, project } from "./vitest.shared.js";

// Most files share the modules a worker has already loaded: loading the app again for each
// file took longer than running the tests.
export default defineConfig({
  test: { ...project, name: "app", isolate: false, exclude: [...mocked, "**/node_modules/**"] },
});
