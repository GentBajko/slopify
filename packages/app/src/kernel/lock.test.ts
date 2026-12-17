import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { acquireInstanceLock } from "./lock.js";

function lockPath(): string {
  return join(mkdtempSync(join(tmpdir(), "slopify-lock-")), ".lock");
}

// A pid that is certainly gone: spawnSync only returns once the child has been reaped.
function deadPid(): number {
  const { pid } = spawnSync(process.execPath, ["-e", ""]);
  if (pid === undefined) {
    throw new Error("could not spawn a process to retire");
  }
  return pid;
}

describe("acquireInstanceLock", () => {
  it("writes the holding pid and removes the file on release", () => {
    const path = lockPath();

    const lock = acquireInstanceLock(path);
    expect(readFileSync(path, "utf8").trim().split(" ")[0]).toBe(String(process.pid));

    lock.release();
    expect(() => readFileSync(path, "utf8")).toThrow();
  });

  it("refuses a second holder while the first is alive", () => {
    const path = lockPath();
    acquireInstanceLock(path);

    expect(() => acquireInstanceLock(path)).toThrow(
      /already running on this data directory \(process \d+\)/,
    );
  });

  it("reclaims a lock whose process is gone", () => {
    const path = lockPath();
    writeFileSync(path, `${deadPid()}\n`);

    const lock = acquireInstanceLock(path);

    expect(readFileSync(path, "utf8").trim().split(" ")[0]).toBe(String(process.pid));
    lock.release();
  });

  // In a container the app is always pid 1, so after a hard shutdown the leftover lock names
  // the new process itself. Its start time is what tells the two lives apart.
  it("reclaims a lock left by an earlier process that had this same pid", () => {
    const path = lockPath();
    writeFileSync(path, `${process.pid} 1000\n`);

    const lock = acquireInstanceLock(path);

    expect(readFileSync(path, "utf8").trim().split(" ")[0]).toBe(String(process.pid));
    lock.release();
  });

  it("reclaims a pid-only lock that names this process, written before start times", () => {
    const path = lockPath();
    writeFileSync(path, `${process.pid}\n`);

    const lock = acquireInstanceLock(path);

    lock.release();
    expect(() => readFileSync(path, "utf8")).toThrow();
  });

  // After a power cut the leftover lock names a pid that some other program soon gets.
  it.runIf(process.platform === "linux")(
    "reclaims a lock written before the last restart of the computer, though its pid is in use again",
    () => {
      const path = lockPath();
      writeFileSync(path, `${process.ppid} 1000 0b6e4d5c-1111-4222-8333-444455556666\n`);

      const lock = acquireInstanceLock(path);

      expect(readFileSync(path, "utf8").trim().split(" ")[0]).toBe(String(process.pid));
      lock.release();
      expect(() => readFileSync(path, "utf8")).toThrow();
    },
  );

  it.runIf(process.platform === "linux")(
    "refuses a live holder that wrote its lock since the computer started",
    () => {
      const path = lockPath();
      const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
      writeFileSync(path, `${process.ppid} 1000 ${boot}\n`);

      expect(() => acquireInstanceLock(path)).toThrow(/already running on this data directory/);
    },
  );

  it("refuses a live holder whose lock doesn't say which start of the computer it is from", () => {
    const path = lockPath();
    writeFileSync(path, `${process.ppid} 1000\n`);

    expect(() => acquireInstanceLock(path)).toThrow(/already running on this data directory/);
  });

  it("reclaims a lock file that holds no readable pid", () => {
    const path = lockPath();
    writeFileSync(path, "");

    const lock = acquireInstanceLock(path);

    expect(readFileSync(path, "utf8").trim().split(" ")[0]).toBe(String(process.pid));
    lock.release();
  });

  it("leaves a lock taken over by someone else alone on release", () => {
    const path = lockPath();
    const lock = acquireInstanceLock(path);
    const other = String(deadPid());
    writeFileSync(path, `${other}\n`);

    lock.release();

    expect(readFileSync(path, "utf8").trim()).toBe(other);
  });
});
