import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { attachNewspicSpec } from "./commands/attach-newspic-spec";
import { render } from "./commands/render";
import { loadConfig, normalizeConfig, saveConfig } from "./config";
import {
  composeNewspicAssets,
  planNewspicSequence,
  readNewspicExternalImage,
  resolveNewspicSpecPaths,
} from "./newspic-sequence";
import { resolveFullRoute } from "./routes";
import { defaultState, normalizeNewspicRenderSpec, readState, writeState } from "./state";
import { discoverRenderAssets } from "./workflow-materials";

/** 生成只含签名和 IHDR 的最小 PNG，尾部带标记便于区分内容。 */
function png(width: number, height: number, marker = ""): Buffer {
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write("IHDR", 4, "ascii");
  ihdr.writeUInt32BE(width, 8);
  ihdr.writeUInt32BE(height, 12);
  ihdr.writeUInt8(8, 16);
  ihdr.writeUInt8(2, 17);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ihdr, Buffer.from(marker)]);
}

let workspace: string;
let outside: string;
let previousConfig: string | undefined;
let output: ReturnType<typeof spyOn>;

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), "zzhub-newspic-seq-"));
  outside = await mkdtemp(join(tmpdir(), "zzhub-newspic-outside-"));
  previousConfig = process.env.ZZHUB_PIPELINE_CONFIG;
  process.env.ZZHUB_PIPELINE_CONFIG = join(workspace, "config.json");
  saveConfig(normalizeConfig({}));
  output = spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  output.mockRestore();
  if (previousConfig === undefined) delete process.env.ZZHUB_PIPELINE_CONFIG;
  else process.env.ZZHUB_PIPELINE_CONFIG = previousConfig;
  await rm(workspace, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

describe("newspic spec schema", () => {
  test("external image fields stay absent when unused", () => {
    const spec = normalizeNewspicRenderSpec({ pagination_mode: "multi" });
    expect(spec.cover_image).toBeUndefined();
    expect(spec.image_pages).toBeUndefined();
  });

  test("parses cover_image and image_pages and resolves relative paths against the spec dir", () => {
    const spec = normalizeNewspicRenderSpec({
      cover_image: " inputs/cover.png ",
      image_pages: [{ after_page: "1", path: "inputs/a.png" }, { path: "/abs/b.png" }],
    });
    expect(spec.cover_image).toBe("inputs/cover.png");
    expect(spec.image_pages).toEqual([
      { after_page: 1, path: "inputs/a.png", note: null },
      { after_page: 0, path: "/abs/b.png", note: null },
    ]);
    const resolved = resolveNewspicSpecPaths(spec, "/work/zzp");
    expect(resolved.cover_image).toBe("/work/zzp/inputs/cover.png");
    expect(resolved.image_pages!.map((item) => item.path)).toEqual(["/work/zzp/inputs/a.png", "/abs/b.png"]);
  });
});

describe("planNewspicSequence", () => {
  test("places image pages after the given text page, keeping array order at the same slot", () => {
    expect(planNewspicSequence(2, [{ after_page: 0 }, { after_page: 1 }, { after_page: 1 }])).toEqual([
      { source: "image", index: 0 },
      { source: "text", page: 1 },
      { source: "image", index: 1 },
      { source: "image", index: 2 },
      { source: "text", page: 2 },
    ]);
  });

  test("rejects image pages anchored after a text page that was not rendered", () => {
    expect(() => planNewspicSequence(1, [{ after_page: 2 }])).toThrow("只渲染出 1 张文字页");
  });
});

describe("readNewspicExternalImage", () => {
  test("accepts a PNG inside the workspace", async () => {
    const path = join(workspace, "cover.png");
    await writeFile(path, png(1080, 1440, "cover"));
    expect((await readNewspicExternalImage(path, workspace, "cover")).toString("latin1")).toEndWith("cover");
  });

  test("rejects files outside the workspace, including through symlinks", async () => {
    const escaped = join(outside, "secret.png");
    await writeFile(escaped, png(1080, 1440));
    await expect(readNewspicExternalImage(escaped, workspace, "page")).rejects.toThrow("不在任务工作区内");
    await symlink(escaped, join(workspace, "link.png"));
    await expect(readNewspicExternalImage(join(workspace, "link.png"), workspace, "page")).rejects.toThrow("不在任务工作区内");
    await expect(readNewspicExternalImage(join(workspace, "..", "x.png"), workspace, "page")).rejects.toThrow();
  });

  test("rejects relative, missing, non-PNG and non-3:4 cover images", async () => {
    await expect(readNewspicExternalImage("cover.png", workspace, "cover")).rejects.toThrow("绝对路径");
    await expect(readNewspicExternalImage(join(workspace, "missing.png"), workspace, "page")).rejects.toThrow("不存在");
    const jpeg = join(workspace, "photo.png");
    await writeFile(jpeg, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]));
    await expect(readNewspicExternalImage(jpeg, workspace, "page")).rejects.toThrow();
    const wide = join(workspace, "wide.png");
    await writeFile(wide, png(1920, 1080));
    await expect(readNewspicExternalImage(wide, workspace, "cover")).rejects.toThrow("3:4");
    expect(await readNewspicExternalImage(wide, workspace, "page")).toBeInstanceOf(Buffer);
  });
});

describe("composeNewspicAssets", () => {
  async function renderedOutput(pageCount: number) {
    const outputDir = join(workspace, "posts", "t", "images", "newspic");
    await mkdir(outputDir, { recursive: true });
    await writeFile(join(outputDir, "cover.png"), png(1080, 1440, "rendered-cover"));
    const assets: Array<{ kind: "cover" | "page"; route: "wechat-newspic"; path: string; index?: number }> = [
      { kind: "cover", route: "wechat-newspic", path: join(outputDir, "cover.png") },
    ];
    for (let page = 1; page <= pageCount; page += 1) {
      const path = join(outputDir, `article-${String(page).padStart(2, "0")}.png`);
      await writeFile(path, png(1080, 1440, `text-${page}`));
      assets.push({ kind: "page", route: "wechat-newspic", path, index: page });
    }
    return { outputDir, assets };
  }

  test("returns rendered assets untouched without external images", async () => {
    const { outputDir, assets } = await renderedOutput(2);
    const spec = normalizeNewspicRenderSpec({ pagination_mode: "multi" });
    expect(await composeNewspicAssets({ spec, workspaceRoot: workspace, outputDir, assets })).toBe(assets);
  });

  test("replaces the cover, interleaves image pages and removes stale pages", async () => {
    const { outputDir, assets } = await renderedOutput(2);
    await writeFile(join(outputDir, "article-09.png"), png(10, 10, "stale"));
    for (const name of ["cover", "a", "b", "c"]) await writeFile(join(workspace, `${name}.png`), png(1080, 1440, `ext-${name}`));
    const spec = normalizeNewspicRenderSpec({
      pagination_mode: "multi",
      max_pages: 19,
      cover_image: join(workspace, "cover.png"),
      image_pages: [
        { after_page: 0, path: join(workspace, "a.png") },
        { after_page: 1, path: join(workspace, "b.png") },
        { after_page: 1, path: join(workspace, "c.png") },
      ],
    });
    const composed = await composeNewspicAssets({ spec, workspaceRoot: workspace, outputDir, assets });
    const markers = await Promise.all(composed.map(async (asset) => (await readFile(asset.path, "latin1")).slice(33)));
    expect(markers).toEqual(["ext-cover", "ext-a", "text-1", "ext-b", "ext-c", "text-2"]);
    expect(composed.map((asset) => asset.index)).toEqual([undefined, 1, 2, 3, 4, 5]);
    expect((await readdir(outputDir)).sort()).toEqual(["article-01.png", "article-02.png", "article-03.png", "article-04.png", "article-05.png", "cover.png"]);
  });

  test("enforces the WeChat photo limit and max_pages before touching disk", async () => {
    const { outputDir, assets } = await renderedOutput(18);
    await writeFile(join(workspace, "a.png"), png(1080, 1440));
    const tooMany = normalizeNewspicRenderSpec({
      image_pages: [{ after_page: 0, path: join(workspace, "a.png") }, { after_page: 0, path: join(workspace, "a.png") }],
    });
    await expect(composeNewspicAssets({ spec: tooMany, workspaceRoot: workspace, outputDir, assets })).rejects.toThrow("超过微信上限 20 张");
    const capped = normalizeNewspicRenderSpec({ max_pages: 18, image_pages: [{ after_page: 0, path: join(workspace, "a.png") }] });
    await expect(composeNewspicAssets({ spec: capped, workspaceRoot: workspace, outputDir, assets })).rejects.toThrow("max_pages=18");
    expect((await readFile(join(outputDir, "article-01.png"), "latin1")).slice(33)).toBe("text-1");
  });
});

describe("render with external newspic images", () => {
  async function newspicTask() {
    const assetPath = join(workspace, "posts", "2026-12", "贴图");
    await mkdir(assetPath, { recursive: true });
    await writeFile(join(assetPath, "post.md"), "第一段配文。\n\n第二段配文。", "utf8");
    const state = defaultState();
    state.run_id = "newspic-seq";
    state.workspace_root = workspace;
    state.asset_path = assetPath;
    state.state_path = join(assetPath, "workflow-state.json");
    state.route = resolveFullRoute("发贴图", { account: "default", contentForm: "newspic", targets: ["wechat"] });
    state.intent.content_form = "newspic";
    state.intent.targets = ["wechat"];
    state.intent.newspic_render = normalizeNewspicRenderSpec({ pagination_mode: "multi", max_pages: 19 });
    state.metadata = { ...state.metadata, title: "贴图标题", slug: "newspic", date: "2026-12-22" };
    state.content_review.status = "passed";
    state.phase.prepare.status = "done";
    state.phase.current = "render";
    await writeState(state.state_path, state);
    // 桩插件：输出封面和两张文字页，与 Typeset 的文件命名一致。
    const pluginPath = join(workspace, "stub-renderer.mjs");
    await writeFile(pluginPath, `import {mkdir,writeFile} from "node:fs/promises"; import {join} from "node:path";
const png=(m)=>{const h=Buffer.alloc(25);h.writeUInt32BE(13,0);h.write("IHDR",4,"ascii");h.writeUInt32BE(1080,8);h.writeUInt32BE(1440,12);h.writeUInt8(8,16);h.writeUInt8(2,17);return Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),h,Buffer.from(m)]);};
export default {name:"stub",async render(input){await mkdir(input.outputDir,{recursive:true});const assets=[{kind:"cover",route:input.route,path:join(input.outputDir,"cover.png")}];await writeFile(assets[0].path,png("rendered-cover"));
for(const p of [1,2]){const path=join(input.outputDir,"article-0"+p+".png");await writeFile(path,png("text-"+p));assets.push({kind:"page",route:input.route,path,index:p});}
return {assets,pageCount:2,pages:[{page:1,imageCount:0,imageSources:[]},{page:2,imageCount:0,imageSources:[]}]};}};`);
    const config = loadConfig();
    config.plugins.imageRenderer = pluginPath;
    saveConfig(config);
    return state;
  }

  test("attach-newspic-spec resolves relative paths and render emits the final order", async () => {
    const state = await newspicTask();
    const inputs = join(workspace, "inputs");
    await mkdir(inputs);
    for (const name of ["cover", "keyvisual", "usage", "benchmark"]) await writeFile(join(inputs, `${name}.png`), png(1080, 1440, `ext-${name}`));
    const specPath = join(workspace, "newspic-render.json");
    await writeFile(specPath, JSON.stringify({
      pagination_mode: "multi",
      max_pages: 19,
      cover_image: "inputs/cover.png",
      image_pages: [
        { after_page: 0, path: "inputs/keyvisual.png" },
        { after_page: 1, path: "inputs/usage.png" },
        { after_page: 1, path: "inputs/benchmark.png" },
      ],
    }));
    await attachNewspicSpec(["--state", state.state_path, "--file", specPath]);
    expect((await readState(state.state_path)).intent.newspic_render?.cover_image).toBe(join(inputs, "cover.png"));

    await render(["--state", state.state_path]);
    const rendered = await readState(state.state_path);
    expect(rendered.phase.render.status).toBe("done");
    const markers = await Promise.all(rendered.images.render_assets.map(async (asset) => (await readFile(asset.path, "latin1")).slice(33)));
    expect(markers).toEqual(["ext-cover", "ext-keyvisual", "text-1", "ext-usage", "ext-benchmark", "text-2"]);
    // 磁盘自愈得到的顺序与登记的产物一致。
    expect((await discoverRenderAssets(rendered)).map((asset) => asset.path)).toEqual(rendered.images.render_assets.map((asset) => asset.path));
  });

  test("attach-newspic-spec refuses images outside the workspace", async () => {
    const state = await newspicTask();
    await writeFile(join(outside, "cover.png"), png(1080, 1440));
    const specPath = join(outside, "spec.json");
    await writeFile(specPath, JSON.stringify({ pagination_mode: "multi", cover_image: "cover.png" }));
    await expect(attachNewspicSpec(["--state", state.state_path, "--file", specPath])).rejects.toThrow("不在任务工作区内");
    expect((await readState(state.state_path)).intent.newspic_render?.cover_image).toBeUndefined();
  });
});
