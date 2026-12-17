import { readFileSync } from "node:fs";
import { open, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { hasErrnoCode } from "../../kernel/errors.js";

// Linux gives every start of the computer its own id; elsewhere there is none.
const bootId = readBootId();

// Models run one at a time per data directory, including requests from separate app
// processes. A canceled waiter never removes another request's lock. The lock names its holder's
// pid and which start of the computer wrote it, as the instance lock does.
export async function claimWorker(
  cacheDir: string,
  signal: AbortSignal,
): Promise<() => Promise<void>> {
  const path = join(cacheDir, "alignment-worker.lock");
  for (;;) {
    signal.throwIfAborted();
    try {
      const file = await open(path, "wx", 0o600);
      try {
        try {
          await file.writeFile([process.pid, ...(bootId === undefined ? [] : [bootId])].join(" "));
        } finally {
          await file.close();
        }
      } catch (error) {
        await rm(path, { force: true });
        throw error;
      }
      return async () => {
        await rm(path, { force: true });
      };
    } catch (error) {
      if (!hasErrnoCode(error, "EEXIST")) throw error;
    }
    try {
      const [pidText, boot] = (await readFile(path, "utf8")).trim().split(/\s+/);
      // Nothing that ran before the computer last started still runs, though its pid may be in use.
      if (bootId !== undefined && boot !== undefined && boot !== bootId) {
        await rm(path, { force: true });
        continue;
      }
      const owner = Number(pidText);
      if (
        (!Number.isInteger(owner) || owner <= 0) &&
        Date.now() - (await stat(path)).mtimeMs > 10_000
      ) {
        await rm(path, { force: true });
        continue;
      }
      if (Number.isInteger(owner) && owner > 0) {
        try {
          process.kill(owner, 0);
        } catch (error) {
          if (hasErrnoCode(error, "ESRCH")) {
            await rm(path, { force: true });
            continue;
          }
          throw error;
        }
      }
    } catch (error) {
      if (!hasErrnoCode(error, "ENOENT")) throw error;
    }
    await setTimeout(250, undefined, { signal });
  }
}

function readBootId(): string | undefined {
  try {
    return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim() || undefined;
  } catch {
    return undefined;
  }
}
