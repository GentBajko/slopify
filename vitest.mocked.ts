import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The test files of a package that replace a module (`vi.mock`). The others share the modules
// a worker has already loaded, which replacing one would change for them.
export function mockedTests(directory: string, include: readonly string[]): string[] {
  return globSync(include, { cwd: directory })
    .filter((file) =>
      /\bvi\.(?:mock|doMock|resetModules)\(/.test(readFileSync(join(directory, file), "utf8")),
    )
    .map((file) => file.replaceAll("\\", "/"));
}
