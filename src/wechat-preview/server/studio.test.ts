import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { tmpdir } from "os";
import { join } from "path";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { startPreviewServer, type StartPreviewServerResult } from "./http";
import { loadConfig, saveConfig } from "../../config";

let server: StartPreviewServerResult;
const previousConfig = process.env.ZZHUB_PIPELINE_CONFIG;
const previousServerDir = process.env.ZZHUB_WECHAT_PREVIEW_DIR;
let testDir: string;
let testConfigPath: string;

beforeAll(async () => {
  testDir = mkdtempSync(join(tmpdir(), "zzhub-test-studio-"));
  testConfigPath = join(testDir, "config", "config.json");
  process.env.ZZHUB_PIPELINE_CONFIG = testConfigPath;
  process.env.ZZHUB_WECHAT_PREVIEW_DIR = join(testDir, "server");
  server = await startPreviewServer({
    host: "127.0.0.1",
    port: 0,
    reuseExisting: false,
  });
});

afterAll(() => {
  server.stop?.();
  rmSync(testDir, { recursive: true, force: true });
  if (previousConfig === undefined) delete process.env.ZZHUB_PIPELINE_CONFIG;
  else process.env.ZZHUB_PIPELINE_CONFIG = previousConfig;
  if (previousServerDir === undefined) delete process.env.ZZHUB_WECHAT_PREVIEW_DIR;
  else process.env.ZZHUB_WECHAT_PREVIEW_DIR = previousServerDir;
});

describe("wechat-preview studio server APIs", () => {
  test("GET /api/studio/config returns accounts, plugins and sample markdown", async () => {
    const res = await fetch(`${server.url}/api/studio/config`);
    expect(res.status).toBe(200);

    const data = (await res.json()) as any;
    expect(data.defaultAccount).toBeDefined();
    expect(data.accounts).toBeDefined();
    expect(data.plugins).toBeDefined();
    expect(Array.isArray(data.plugins)).toBe(true);

    const pluginIds = data.plugins.map((p: any) => p.id);
    expect(pluginIds).toContain("callout");
    expect(pluginIds).toContain("highlight");
    expect(pluginIds).toContain("kbd");
    expect(pluginIds).toContain("badge");

    expect(typeof data.sampleMarkdown).toBe("string");
    expect(data.sampleMarkdown.length).toBeGreaterThan(0);
  });

  test("POST /api/studio/save-config updates and persists theme settings", async () => {
    const payload = {
      account: "default",
      editorVars: {
        "--brand": "#336699",
      },
      exportTheme: {
        bodyLineHeight: "1.92",
        primaryColor: "#336699",
        bodyFontSize: "20px",
        bodyParagraphSpacing: "1.6em",
      },
      syntaxPresets: {
        h2: "gradient-pill",
        blockquote: "tint-card",
      },
      customCss: "/* studio test css */\nh2 { color: #336699; }",
      structure: { numberedHeadings: true, headingLabel: "章节" },
    };

    const res = await fetch(`${server.url}/api/studio/save-config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });

    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data.ok).toBe(true);
    expect(data.account).toBe("default");

    // Fetch config back to verify persistence
    const checkRes = await fetch(`${server.url}/api/studio/config`);
    const checkData = (await checkRes.json()) as any;
    const defaultAccount = checkData.accounts.default;
    expect(defaultAccount.theme.editorVars["--brand"]).toBe("#336699");
    expect(defaultAccount.theme.exportTheme.bodyLineHeight).toBe("1.92");
    expect(defaultAccount.theme.exportTheme.bodyFontSize).toBe("20px");
    expect(defaultAccount.theme.exportTheme.bodyParagraphSpacing).toBe("1.6em");
    expect(defaultAccount.theme.syntaxPresets?.h2).toBe("gradient-pill");
    expect(defaultAccount.theme.syntaxPresets?.blockquote).toBe("tint-card");
    expect(defaultAccount.customCssContent).toContain("/* studio test css */");
    const cleared = await fetch(`${server.url}/api/studio/save-config`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ account: "default", structure: { headingLabel: "" }, syntaxPresets: {} }),
    });
    expect(cleared.status).toBe(200);
    const saved = JSON.parse(readFileSync(testConfigPath, "utf8"));
    expect(saved.wx.accounts.default.theme.structure.headingLabel).toBe("");
    expect(saved.wx.accounts.default.theme.syntaxPresets).toEqual({});
  });

  test("saves motion components and removes the ones sent as null", async () => {
    const save = async (structure: object) => {
      const res = await fetch(`${server.url}/api/studio/save-config`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ account: "default", structure }),
      });
      return { status: res.status, structure: JSON.parse(readFileSync(testConfigPath, "utf8")).wx.accounts.default.theme.structure };
    };
    const motionDivider = { variant: "wave-dots", label: "继续" };
    const saved = await save({ headingLabel: "", motionDivider, quoteMotion: { variant: "spark" } });
    expect(saved.status).toBe(200);
    expect(saved.structure).toMatchObject({ motionDivider, quoteMotion: { variant: "spark" } });
    const removed = await save({ quoteMotion: null });
    expect(removed.structure.motionDivider).toEqual(motionDivider);
    expect("quoteMotion" in removed.structure).toBe(false);
    expect((await save({ motionDivider: { variant: "star" } })).status).toBe(400);
    expect("motionDivider" in (await save({ motionDivider: null })).structure).toBe(false);
  });

  test("rejects malformed settings and cross-origin writes without changing files", async () => {
    const before = readFileSync(testConfigPath, "utf8");
    for (const payload of [null, [], { editorVars: { "--brand": 42 } }, { structure: { numberedHeadings: "yes" } }, { account: "../../outside" }]) {
      const res = await fetch(`${server.url}/api/studio/save-config`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
      });
      expect(res.status).toBe(400);
    }
    const res = await fetch(`${server.url}/api/studio/save-config`, {
      method: "POST", headers: { "content-type": "text/plain", origin: "https://other.example" },
      body: JSON.stringify({ customCss: "p { color: red; }" }),
    });
    expect(res.status).toBe(403);
    expect(readFileSync(testConfigPath, "utf8")).toBe(before);
  });

  test("loads account article theme CSS, structure and header into Studio", async () => {
    const themeDir = join(testDir, "theme");
    mkdirSync(themeDir);
    const files = {
      "manifest.json": JSON.stringify({ schemaVersion: 1, engineVersion: 1, id: "studio", name: "Studio theme", version: "1.0.0", structure: { quoteLabel: "From template", headerImage: "header.png" } }),
      "article.css": "p { color: #123456; }", "example.md": "body", "preview.html": "preview", "LICENSE.txt": "test", "header.png": "image",
    };
    for (const [name, content] of Object.entries(files)) writeFileSync(join(themeDir, name), content);
    const config = loadConfig();
    config.wx.accounts.default.articleTheme = themeDir;
    saveConfig(config);
    try {
      const data = await (await fetch(`${server.url}/api/studio/config`)).json() as any;
      expect(data.accounts.default.articleThemeCss).toContain("#123456");
      expect(data.accounts.default.theme.structure.quoteLabel).toBe("From template");
      expect(data.accounts.default.theme.structure.headerImageUrl).toBe("data:image/png;base64,aW1hZ2U=");
      expect(data.accounts.default.theme.structure.headerImage).toBeUndefined();
    } finally {
      config.wx.accounts.default.articleTheme = null;
      saveConfig(config);
    }
  });

  test("reports a missing configured stylesheet instead of offering an empty replacement", async () => {
    const config = loadConfig();
    const originalCss = config.wx.accounts.default.customCss;
    config.wx.accounts.default.customCss = "missing.css";
    saveConfig(config);
    try {
      const response = await fetch(`${server.url}/api/studio/config`);
      expect(response.status).toBe(500);
      expect((await response.json() as any).error).toContain("Failed to read custom CSS");
    } finally {
      config.wx.accounts.default.customCss = originalCss;
      saveConfig(config);
    }
  });

  test("loads standalone defaults without depending on account CSS or styles", async () => {
    const path = join(testDir, "config", "studio-style.json");
    writeFileSync(path, JSON.stringify({ schemaVersion: 1, engineVersion: 1, id: "style", name: "Style", version: "1.0.0",
      css: "p { color: #123456; }", exportTheme: { bodyFontSize: "18px" }, syntaxPresets: { h2: "contrast-green" } }));
    const config = loadConfig();
    const original = { ...config.wx.accounts.default };
    config.wx.accounts.default.articleTheme = "studio-style.json";
    config.wx.accounts.default.customCss = "missing.css";
    saveConfig(config);
    try {
      const response = await fetch(`${server.url}/api/studio/config`);
      expect(response.status).toBe(200);
      const data = await response.json() as any;
      expect(data.accounts.default.theme.exportTheme.bodyFontSize).toBe("18px");
      expect(data.accounts.default.theme.syntaxPresets.h2).toBe("contrast-green");
      expect(data.accounts.default.articleThemeCss).toContain("#123456");
      expect(data.accounts.default.customCssContent).toBe("");
      expect(data.accounts.default.articleThemeStandalone).toBe(true);
    } finally {
      config.wx.accounts.default = original;
      saveConfig(config);
    }
  });

  test("GET /studio serves the Studio HTML dashboard", async () => {
    const res = await fetch(`${server.url}/studio`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("WeChat Visual Studio");
    expect(html).toContain("studio.js");
    expect(html).toContain('id="btn-export-config"');
  });

  test("external Studio serves plugin resources without exposing files outside its root", async () => {
    const root = join(testDir, "plugin-assets");
    mkdirSync(root);
    writeFileSync(join(root, "studio.html"), '<script src="/studio.js"></script><link href="/style.css"><a href="/">History</a>');
    writeFileSync(join(root, "studio.js"), "/* plugin studio */");
    writeFileSync(join(testDir, "private.txt"), "private");
    symlinkSync(join(testDir, "private.txt"), join(root, "outside.txt"));
    const pluginPath = join(testDir, "studio-plugin.mjs");
    writeFileSync(pluginPath, `export default {name:'studio-test',render(){},studio(){return {root:${JSON.stringify(root)},entry:'studio.html'}}}`);
    const config = loadConfig();
    const original = config.plugins.markdownRenderer;
    config.plugins.markdownRenderer = pluginPath;
    saveConfig(config);
    let external: StartPreviewServerResult | undefined;
    const originalServerDir = process.env.ZZHUB_WECHAT_PREVIEW_DIR;
    process.env.ZZHUB_WECHAT_PREVIEW_DIR = join(testDir, "external-server");
    try {
      external = await startPreviewServer({ host: "127.0.0.1", port: 0, reuseExisting: false });
      const page = await (await fetch(`${external.url}/studio`)).text();
      expect(page).toContain('src="/studio-assets/studio.js"');
      expect(page).toContain('href="/studio-assets/style.css"');
      expect(page).toContain('<a href="/">History</a>');
      expect(await (await fetch(`${external.url}/studio-assets/studio.js`)).text()).toBe("/* plugin studio */");
      expect((await fetch(`${external.url}/studio-assets/outside.txt`)).status).toBe(404);
      expect((await fetch(`${external.url}/studio-assets/..%2fprivate.txt`)).status).toBe(404);
      expect((await fetch(`${external.url}/api/studio/config`)).status).toBe(200);
    } finally {
      external?.stop?.();
      process.env.ZZHUB_WECHAT_PREVIEW_DIR = originalServerDir;
      config.plugins.markdownRenderer = original;
      saveConfig(config);
    }
  });
});
