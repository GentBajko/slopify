import { join } from "node:path";
import { mockedTests } from "../../vitest.mocked.ts";
import { aliases } from "./aliases.ts";

const directory = import.meta.dirname;
const include = ["src/**/*.test.ts", "src/**/*.test.tsx"];

export const resolve = { alias: aliases(directory) };
export const project = {
  root: directory,
  environment: "happy-dom",
  include,
  setupFiles: [join(directory, "../../vitest.fresh.ts"), join(directory, "vitest.setup.ts")],
  passWithNoTests: true,
};
export const mocked = mockedTests(directory, include);
