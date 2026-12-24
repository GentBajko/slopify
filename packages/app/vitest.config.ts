import { defineConfig } from "vitest/config";
import { mocked, project } from "./vitest.shared.js";

// Most files share a process and the libraries it has loaded (`vitest.fresh.ts` loads the app's
// own modules anew): loading everything for each file took longer than running the tests.
export default defineConfig({
  test: { ...project, name: "app", isolate: false, exclude: [...mocked, "**/node_modules/**"] },
});
