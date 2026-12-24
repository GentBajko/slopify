import { join } from "node:path";
import { mockedTests } from "../../vitest.mocked.js";

const include = ["src/**/*.test.ts", "test/**/*.test.ts"];

export const project = {
  root: import.meta.dirname,
  include,
  setupFiles: [join(import.meta.dirname, "../../vitest.fresh.ts")],
  passWithNoTests: true,
  // Shared Windows runners are several times slower at SQLite, process and file work, and a
  // different handful of integration cases crossed the default five seconds on each run. Linux
  // keeps the default, so a genuinely slow test still shows up there.
  ...(process.platform === "win32" ? { testTimeout: 30_000, hookTimeout: 30_000 } : {}),
};

export const mocked = mockedTests(import.meta.dirname, include);
