import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeCloudJob } from "./pipeline";
import { AccountStore, JobStore, type CloudJobInput, type StoredCloudJob } from "./store";

test("cloud-worker direct article publish uploads rendered local cover and blocks local markdown image", async () => {
  const root = await mkdtemp(join(tmpdir(), "zzp-direct-article-"));
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1SMAAAAASUVORK5CYII=", "base64");
  const uploaded: string[] = [];
  let draft: any;
  const relay = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path.startsWith("/photos/")) return new Response(png, { headers: { "content-type": "image/png" } });
      if (path.endsWith("/token")) return Response.json({ data: { accessToken: "test-token" } });
      if (path.endsWith("/material/add_material")) {
        const data = await request.formData();
        uploaded.push((data.get("media") as File).name);
        return Response.json({ media_id: `image-${uploaded.length}`, url: `https://mmbiz.example/${uploaded.length}.png` });
      }
      if (path.endsWith("/draft/add")) {
        draft = await request.json();
        return Response.json({ media_id: "confirmed-article-draft" });
      }
      return new Response("unexpected request", { status: 500 });
    },
  });

  const previous = {
    config: process.env.PIPELINE_CONFIG_FILE,
    relay: process.env.ZZHUB_WX_BASE_URL,
    allowPrivate: process.env.ZZHUB_ALLOW_PRIVATE_IMAGE_URLS,
    exportEngine: process.env.PIPELINE_ARTICLE_EXPORT_ENGINE,
  };

  try {
    const config = join(root, "config.json");
    await writeFile(config, "{}");
    process.env.PIPELINE_CONFIG_FILE = config;
    process.env.ZZHUB_WX_BASE_URL = relay.url.origin;
    process.env.ZZHUB_ALLOW_PRIVATE_IMAGE_URLS = "1";
    process.env.PIPELINE_ARTICLE_EXPORT_ENGINE = "dom";

    const accounts = new AccountStore(join(root, "accounts.json"));
    await accounts.set({ account: "test-account", appId: "test-app", appSecret: "test-secret", pat: "test-pat", updatedAt: new Date().toISOString() });
    const store = new JobStore(join(root, "jobs.json"));

    const okInput: CloudJobInput = {
      idempotencyKey: "direct-article-ok",
      account: "test-account",
      title: "直接发布文章测试",
      contentForm: "article",
      body: `# 测试标题\n\n第一段正文。\n\n![配图](${relay.url.origin}/photos/inline.png)\n`,
    };
    const { body: okBody, ...okPublic } = okInput;
    const okJob: StoredCloudJob = {
      id: "job-ok",
      requestHash: "test-ok",
      input: okPublic,
      body: okBody,
      status: "running",
      step: "queued",
      runId: null,
      statePath: null,
      error: null,
      result: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
    };
    await executeCloudJob(okJob, okInput, store, accounts, root);
    expect(okJob.step).toBe("done");
    expect(draft.articles[0].article_type).toBe("news");
    expect(uploaded).toEqual(["cover.png", "inline.png"]);

    const secretImg = join(root, "secret.png");
    await writeFile(secretImg, png);
    const badInput: CloudJobInput = {
      idempotencyKey: "direct-article-bad",
      account: "test-account",
      title: "越权本地图片测试",
      contentForm: "article",
      body: `# 测试标题\n\n![leak](${secretImg})\n`,
    };
    const { body: badBody, ...badPublic } = badInput;
    const badJob: StoredCloudJob = {
      id: "job-bad",
      requestHash: "test-bad",
      input: badPublic,
      body: badBody,
      status: "running",
      step: "queued",
      runId: null,
      statePath: null,
      error: null,
      result: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
    };
    await expect(executeCloudJob(badJob, badInput, store, accounts, root)).rejects.toThrow("Local file image paths are not allowed in cloud-worker mode");
  } finally {
    if (previous.config === undefined) delete process.env.PIPELINE_CONFIG_FILE; else process.env.PIPELINE_CONFIG_FILE = previous.config;
    if (previous.relay === undefined) delete process.env.ZZHUB_WX_BASE_URL; else process.env.ZZHUB_WX_BASE_URL = previous.relay;
    if (previous.allowPrivate === undefined) delete process.env.ZZHUB_ALLOW_PRIVATE_IMAGE_URLS; else process.env.ZZHUB_ALLOW_PRIVATE_IMAGE_URLS = previous.allowPrivate;
    if (previous.exportEngine === undefined) delete process.env.PIPELINE_ARTICLE_EXPORT_ENGINE; else process.env.PIPELINE_ARTICLE_EXPORT_ENGINE = previous.exportEngine;
    relay.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
