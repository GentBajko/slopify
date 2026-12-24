import { defineConfig } from "vitest/config";
import { mocked, project, resolve } from "./vitest.shared.ts";

// Most files share a process and the libraries it has loaded (`vitest.fresh.ts` loads the page's
// own modules anew): loading everything for each file took longer than running the tests.
export default defineConfig({
  resolve,
  test: { ...project, name: "web", isolate: false, exclude: [...mocked, "**/node_modules/**"] },
});
