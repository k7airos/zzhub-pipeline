import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as mynoStyle from "@akairos/myno/style-config";
import { readArticleTheme } from "../article-theme";
import { buildWechatExportDiagnostics, collectStrippedCssWarnings } from "./wechat-export";

let workDir = "";

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), "zzp-article-theme-cli-"));
});

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
});

function runCli(args: string[], extraEnv: Record<string, string> = {}) {
  const proc = Bun.spawnSync({
    cmd: [process.execPath, "src/cli.ts", ...args],
    cwd: join(import.meta.dir, "../.."),
    env: {
      ...process.env,
      NO_COLOR: "1",
      ZZHUB_PIPELINE_CONFIG: join(workDir, "config.json"),
      ...extraEnv,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: proc.exitCode,
    stdout: new TextDecoder().decode(proc.stdout),
    stderr: new TextDecoder().decode(proc.stderr),
  };
}

describe("article-theme CLI", () => {
  test("--schema outputs JSON Schema, allowedStyleProperties, dataWechatNodes, and cssSafetyRules", () => {
    const res = runCli(["article-theme", "--schema"]);
    expect(res.exitCode).toBe(0);
    const data = JSON.parse(res.stdout);
    expect(data.schema?.type).toBe("object");
    expect(data.schema?.properties?.schemaVersion).toBeDefined();
    expect(Array.isArray(data.allowedStyleProperties)).toBe(true);
    expect(data.allowedStyleProperties).toContain("font-size");
    expect(Array.isArray(data.dataWechatNodes)).toBe(true);
    expect(data.dataWechatNodes).toContain("heading-2");
    expect(data.cssSafetyRules?.maxCssLength).toBe(256_000);
    expect(data.cssSafetyRules?.maxHeaderImageUrlLength).toBe(6_990_550);
  });

  test("--presets outputs stylePacks, colorPalettes, syntaxCategories, editorVars, and exportTheme", () => {
    const res = runCli(["article-theme", "--presets"]);
    expect(res.exitCode).toBe(0);
    const data = JSON.parse(res.stdout);
    expect(Array.isArray(data.stylePacks)).toBe(true);
    expect(data.stylePacks.length).toBeGreaterThan(0);
    expect(Array.isArray(data.colorPalettes)).toBe(true);
    expect(data.colorPalettes.length).toBeGreaterThan(0);
    expect(Array.isArray(data.syntaxCategories)).toBe(true);
    expect(typeof data.editorVars["--brand"]).toBe("string");
    expect(typeof data.exportTheme.bodyColor).toBe("string");
  });

  test("--init scaffolds a valid standalone wechat-style.json that passes readArticleTheme and --path", async () => {
    const outFile = join(workDir, "wechat-style.json");
    const res = runCli([
      "article-theme",
      "--init", outFile,
      "--pack", "slate",
      "--palette", "forest-sage",
      "--id", "editorial-sage",
      "--name", "Editorial Sage",
      "--footer", "公众号 · 测试专栏",
    ]);
    expect(res.exitCode).toBe(0);
    const created = JSON.parse(res.stdout);
    expect(created.id).toBe("editorial-sage");
    expect(created.name).toBe("Editorial Sage");
    expect(created.exportTheme.footerText).toBe("公众号 · 测试专栏");

    const loaded = await readArticleTheme(outFile);
    expect(loaded.manifest.id).toBe("editorial-sage");
    expect(loaded.manifest.css).toBeDefined();

    const validateRes = runCli(["article-theme", "--path", outFile]);
    expect(validateRes.exitCode).toBe(0);
    expect(JSON.parse(validateRes.stdout).hash).toBe(loaded.hash);
  });
});

// 动效套装随 myno 发布；依赖仍是 0.4.8 时跳过。
describe.skipIf(!("MOTION_PRESETS" in mynoStyle))("article-theme motion presets", () => {
  test("--presets lists the five sets and --schema covers every component", () => {
    const presets = JSON.parse(runCli(["article-theme", "--presets"]).stdout).motionPresets;
    expect(presets.map((preset: { id: string }) => preset.id)).toEqual(["geek-terminal", "editorial-calm", "playful-egg", "minimal-pulse", "off"]);
    const { schema, dataWechatNodes } = JSON.parse(runCli(["article-theme", "--schema"]).stdout);
    const fields = schema.properties.structure.properties;
    for (const key of mynoStyle.MOTION_KEYS) expect(Object.keys(fields[key].properties)).toContain("enabled");
    for (const node of ["header-banner", "heading-badge", "motion-divider", "quote-motion", "easter-egg"]) expect(dataWechatNodes).toContain(node);
  });

  test("--init --motion writes a valid theme for every set and rejects unknown ids", async () => {
    for (const { id, structure } of mynoStyle.MOTION_PRESETS) {
      const outFile = join(workDir, `${id}.json`);
      const res = runCli(["article-theme", "--init", outFile, "--motion", id]);
      expect({ id, exitCode: res.exitCode, stderr: res.stderr }).toEqual({ id, exitCode: 0, stderr: "" });
      expect((await readArticleTheme(outFile)).manifest.structure).toMatchObject(structure as object);
    }
    const unknown = runCli(["article-theme", "--init", join(workDir, "x.json"), "--motion", "nope"]);
    expect(unknown.exitCode).not.toBe(0);
    expect(unknown.stderr + unknown.stdout).toContain("geek-terminal");
  }, 20_000);
});

describe("wechat-export --engine and --diagnostics", () => {
  test("collectStrippedCssWarnings flags non-allowlisted properties and unsupported display values", () => {
    const warnings = collectStrippedCssWarnings(`
      .milkdown .editor p { color: #333; display: flex; position: absolute; --brand: #111; }
      .milkdown .editor h2 { display: grid; }
    `);
    expect(warnings.some((w) => w.includes('"position"'))).toBe(true);
    expect(warnings.some((w) => w.includes('display: "flex"'))).toBe(true);
    expect(warnings.some((w) => w.includes('display: "grid"'))).toBe(true);
    expect(warnings.some((w) => w.includes("--brand"))).toBe(false);
    expect(warnings.some((w) => w.includes('"color"'))).toBe(false);
  });

  test("buildWechatExportDiagnostics summarizes counts and engine", () => {
    const diag = buildWechatExportDiagnostics({
      engine: "dom",
      html: `<section><p>Hello <strong>World</strong></p><img src="https://cdn.example.com/a.png" /><img src="data:image/png;base64,AA==" /></section>`,
      semanticHtml: `<h2>One</h2><h3>Two</h3><p>Hello World</p>`,
      customCssText: `p { filter: blur(2px); }`,
    });
    expect(diag.engine).toBe("dom");
    expect(diag.imageCount).toBe(2);
    expect(diag.externalImageCount).toBe(1);
    expect(diag.headingCount).toBe(2);
    expect(diag.charCount).toBe("Hello World".length);
    expect(diag.strippedCssWarnings.length).toBe(1);
  });

  test("wechat-export CLI supports --engine dom --diagnostics end-to-end", async () => {
    const mdPath = join(workDir, "sample.md");
    const outPath = join(workDir, "sample.html");
    const cssPath = join(workDir, "extra.css");
    await writeFile(mdPath, "# Title\n\n## Section 1\n\nHello WeChat world.\n", "utf8");
    await writeFile(cssPath, "p { position: fixed; color: #222; }\n", "utf8");

    const res = runCli([
      "wechat-export",
      "--markdown", mdPath,
      "--out", outPath,
      "--custom-css", cssPath,
      "--engine", "dom",
      "--diagnostics",
      "--summary-only",
      "--no-preview",
    ], { PIPELINE_ARTICLE_EXPORT_ENGINE: "chrome" });
    expect(res.exitCode).toBe(0);
    const data = JSON.parse(res.stdout);
    expect(data.diagnostics.engine).toBe("dom");
    expect(data.diagnostics.headingCount).toBe(1);
    expect(data.diagnostics.charCount).toBeGreaterThan(0);
    expect(data.diagnostics.strippedCssWarnings.some((w: string) => w.includes('"position"'))).toBe(true);
    expect(await readFile(outPath, "utf8")).toContain("Hello WeChat world.");
  }, 20_000);
});

describe("ingest-handoff existing_draft_media_id", () => {
  test("propagates existing_draft_media_id from workflow_handoff into state.intent", async () => {
    const bodyPath = join(workDir, "body.md");
    const handoffPath = join(workDir, "handoff.json");
    const wsPath = join(workDir, "workspace");
    await writeFile(bodyPath, "# Draft Update\n\nUpdated body content.\n", "utf8");
    await writeFile(handoffPath, JSON.stringify({
      workflow_handoff: {
        mode: "new",
        content_form: "article",
        body_path: bodyPath,
        target_account: "default",
        title: "Draft Update",
        user_intent_text: "更新公众号草稿",
        existing_draft_media_id: "media_existing_12345",
      },
    }), "utf8");

    const res = runCli(["ingest-handoff", "--file", handoffPath, "--workspace", wsPath]);
    expect(res.exitCode).toBe(0);
    const data = JSON.parse(res.stdout);
    expect(data.accepted_handoff.existing_draft_media_id).toBe("media_existing_12345");
    const state = JSON.parse(await readFile(data.summary.state_path, "utf8"));
    expect(state.intent.existing_draft_media_id).toBe("media_existing_12345");
  });
});
