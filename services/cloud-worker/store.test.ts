import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AccountStore, JobStore, type StoredCloudJob } from "./store";

let workDir = "";

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), "zzp-worker-store-"));
});

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
});

function makeJob(id: string): StoredCloudJob {
  const now = new Date().toISOString();
  return {
    id,
    requestHash: "hash",
    input: {
      idempotencyKey: `key-${id}`,
      title: "Test",
      contentForm: "article",
      account: "default",
    },
    status: "queued",
    step: "queued",
    runId: null,
    error: null,
    result: null,
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    finishedAt: null,
    body: "hello",
    statePath: null,
  };
}

describe("Cloud worker stores", () => {
  test("JobStore recovers writeChain after a transient persist failure", async () => {
    const blockerPath = join(workDir, "blocker");
    await writeFile(blockerPath, "not-a-directory", "utf8");
    const store = new JobStore(join(blockerPath, "jobs.json"));

    await expect(store.set(makeJob("job-1"))).rejects.toThrow();

    // Remove the file blocking directory creation so subsequent writes can succeed.
    await rm(blockerPath, { force: true });
    await store.set(makeJob("job-2"));

    const persisted = JSON.parse(await readFile(join(blockerPath, "jobs.json"), "utf8"));
    expect(persisted.jobs.map((j: StoredCloudJob) => j.id)).toEqual(["job-1", "job-2"]);
  });

  test("AccountStore recovers writeChain after a transient persist failure", async () => {
    const blockerPath = join(workDir, "acct-blocker");
    await writeFile(blockerPath, "not-a-directory", "utf8");
    const store = new AccountStore(join(blockerPath, "accounts.json"));

    await expect(store.set({
      account: "default",
      appId: "wx1",
      appSecret: "sec1",
      pat: "pat1",
      updatedAt: new Date().toISOString(),
    })).rejects.toThrow();

    await rm(blockerPath, { force: true });
    await store.set({
      account: "second",
      appId: "wx2",
      appSecret: "sec2",
      pat: "pat2",
      updatedAt: new Date().toISOString(),
    });

    const persisted = JSON.parse(await readFile(join(blockerPath, "accounts.json"), "utf8"));
    expect(persisted.accounts.map((a: { account: string }) => a.account)).toEqual(["default", "second"]);
  });
});
