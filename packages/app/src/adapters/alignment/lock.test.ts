import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { claimWorker } from "./lock.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function cache(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "slopify-lock-test-"));
  roots.push(root);
  return root;
}

describe("alignment resource lock", () => {
  it("serializes workers sharing a data directory", async () => {
    const dir = await cache();
    const release = await claimWorker(dir, new AbortController().signal);
    let entered = false;
    const next = claimWorker(dir, new AbortController().signal).then((release) => {
      entered = true;
      return release;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(entered).toBe(false);
    await release();
    await (await next)();
  });
  it("allows a waiting request to cancel without taking another request's lock", async () => {
    const dir = await cache();
    const release = await claimWorker(dir, new AbortController().signal);
    const controller = new AbortController();
    const next = claimWorker(dir, controller.signal);
    controller.abort();
    await expect(next).rejects.toThrow();
    const [pid] = (await readFile(join(dir, "alignment-worker.lock"), "utf8")).split(" ");
    expect(pid).toBe(String(process.pid));
    await release();
  });
  it("recovers a lock left by a terminated process", async () => {
    const dir = await cache();
    await writeFile(join(dir, "alignment-worker.lock"), "2147483647");
    await (await claimWorker(dir, new AbortController().signal))();
  });
  // After a power cut the leftover lock names a pid that some other program soon gets.
  it.runIf(process.platform === "linux")(
    "recovers a lock written before the last restart of the computer, though its pid is in use again",
    async () => {
      const dir = await cache();
      const old = `${process.ppid} 0b6e4d5c-1111-4222-8333-444455556666`;
      await writeFile(join(dir, "alignment-worker.lock"), old);
      await (await claimWorker(dir, AbortSignal.timeout(1_000)))();
    },
  );
  it("waits for a live holder that wrote its lock since the computer started", async () => {
    const dir = await cache();
    const path = join(dir, "alignment-worker.lock");
    const release = await claimWorker(dir, new AbortController().signal);
    const own = await readFile(path, "utf8");
    await release();
    const held = own.replace(String(process.pid), String(process.ppid));
    await writeFile(path, held);
    await expect(claimWorker(dir, AbortSignal.timeout(600))).rejects.toThrow();
    expect(await readFile(path, "utf8")).toBe(held);
  });
});
