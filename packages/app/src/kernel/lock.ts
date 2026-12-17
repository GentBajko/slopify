import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { errnoCode } from "./errors.js";

export interface InstanceLock {
  readonly release: () => void;
}

// The lock records who holds it and when that process started. A pid alone is not enough: in
// a container the app is always pid 1, so after a hard shutdown the leftover lock names the
// new process itself and would refuse it forever. Nor is a live pid: after a power cut the
// computer hands the old number to some other program, so the lock also records which start of
// the computer it was written in.
interface Holder {
  readonly pid: number;
  readonly startedAt: number | undefined;
  readonly bootId: string | undefined;
}

// Seconds since the epoch at which this process started, stable for its whole life.
const startedAt = Math.round(Date.now() / 1000 - process.uptime());

// Linux gives every start of the computer its own id. Elsewhere there is none, and a live pid
// counts as the holder.
const bootId = readBootId();

export function acquireInstanceLock(lockPath: string): InstanceLock {
  const pid = process.pid;
  if (!claim(lockPath, pid)) {
    const holder = holderOf(lockPath);
    if (holder !== undefined && holds(holder, pid)) {
      throw new Error(
        `Slopify is already running on this data directory (process ${holder.pid}). ` +
          "Use the copy that is already open, or stop it (Ctrl+C in its terminal) and start again. " +
          `If no Slopify is running, delete ${lockPath} and try again.`,
      );
    }
    // The recorded process is gone, or the file says nothing usable. Reclaiming it here
    // is what keeps a crash from bricking the data directory until a file is deleted by hand.
    discard(lockPath);
    if (!claim(lockPath, pid)) {
      throw new Error(
        `Another Slopify started on this data directory at the same moment (lock file ${lockPath}). Close the extra copy and start Slopify again.`,
      );
    }
  }
  return {
    release: (): void => {
      const holder = holderOf(lockPath);
      if (holder?.pid === pid && holder.startedAt === startedAt) {
        discard(lockPath);
      }
    },
  };
}

function claim(lockPath: string, pid: number): boolean {
  try {
    const holder = [pid, startedAt, ...(bootId === undefined ? [] : [bootId])].join(" ");
    writeFileSync(lockPath, `${holder}\n`, { flag: "wx", mode: 0o600 });
    return true;
  } catch (error) {
    if (errnoCode(error) === "EEXIST") {
      return false;
    }
    throw error;
  }
}

function holderOf(lockPath: string): Holder | undefined {
  let contents: string;
  try {
    contents = readFileSync(lockPath, "utf8");
  } catch {
    return undefined;
  }
  const [pidText = "", startText, boot] = contents.trim().split(/\s+/);
  const pid = Number(pidText);
  if (!Number.isInteger(pid) || pid <= 0) return undefined;
  const started = startText === undefined ? undefined : Number(startText);
  return { pid, startedAt: Number.isInteger(started) ? started : undefined, bootId: boot };
}

function readBootId(): string | undefined {
  try {
    return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim() || undefined;
  } catch {
    return undefined;
  }
}

// A lock naming this very pid is live only if this process wrote it; one from an earlier
// process that reused the pid (a restarted container) is stale. So is any lock from before the
// computer last started: nothing that ran then is still running.
function holds(holder: Holder, pid: number): boolean {
  if (holder.pid === pid) return holder.startedAt === startedAt;
  if (bootId !== undefined && holder.bootId !== undefined && holder.bootId !== bootId) return false;
  return isAlive(holder.pid);
}

function discard(lockPath: string): void {
  try {
    unlinkSync(lockPath);
  } catch (error) {
    if (errnoCode(error) !== "ENOENT") {
      throw error;
    }
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists and belongs to someone else.
    return errnoCode(error) === "EPERM";
  }
}
