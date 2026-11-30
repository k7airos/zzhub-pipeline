/**
 * Built-in markdown renderer adapter — delegates browser/studio assets to
 * @akairos/myno/adapter while Pipeline owns Chrome/happy-dom execution.
 */

import mynoAdapter from "@akairos/myno/adapter";
import { exportMarkdownToWechatHtml } from "../wechat-preview";
import { findChrome } from "../imgx/runtime";
import { resolveArticleExportEngine } from "../wechat-preview/dom-export";
import { notifyProgress } from "../monitor/recorder";
import type {
  MarkdownRenderPlugin,
  MarkdownRenderInput,
  MarkdownRenderOutput,
  MarkdownStudioAssets,
  PipelinePluginDoctorCheck,
} from "../adapter-types";

export const builtinMarkdownRenderer: MarkdownRenderPlugin = {
  name: "builtin-wechat-preview",
  version: "1.0.0",

  async doctor(): Promise<PipelinePluginDoctorCheck[]> {
    const checks: PipelinePluginDoctorCheck[] = await mynoAdapter.doctor();
    if (resolveArticleExportEngine() === "dom") {
      checks.push({ name: "chrome", ok: true, message: "not required (PIPELINE_ARTICLE_EXPORT_ENGINE=dom)" });
      return checks;
    }

    // Check Chrome/Chromium
    const chromePath = findChrome();
    if (chromePath) {
      checks.push({ name: "chrome", ok: true, message: chromePath });
    } else {
      checks.push({
        name: "chrome",
        ok: false,
        message:
          "Chrome/Chromium not found. Required for WeChat HTML export.\n" +
          "Install one of:\n" +
          "  macOS:   brew install --cask chromium\n" +
          "  Ubuntu:  sudo apt install chromium-browser\n" +
          "  Or install Google Chrome from https://www.google.com/chrome/\n" +
          "  Or set CHROME_PATH environment variable to the binary path.",
      });
    }

    return checks;
  },

  async studio(): Promise<MarkdownStudioAssets> {
    return mynoAdapter.studio();
  },

  async render(input: MarkdownRenderInput): Promise<MarkdownRenderOutput> {
    const browser = await mynoAdapter.browser();
    notifyProgress(input.onProgress, { stage: "render.html", message: "正在导出微信 HTML" });
    const result = await exportMarkdownToWechatHtml({
      markdownPath: input.markdownPath,
      outPath: input.outPath,
      account: input.account,
      title: input.title,
      previewShellOutPath: input.previewShellOutPath,
      customCss: input.customCss,
      articleThemePath: input.articleThemePath,
      themeOverrides: input.themeOverrides,
      timeoutMs: input.timeoutMs,
      debugDir: input.debugDir ?? undefined,
      browserScriptPath: browser.scriptPath,
      engine: input.engine,
    });
    notifyProgress(input.onProgress, { stage: "render.html", message: "微信 HTML 导出完成", current: 1, total: 1, unit: "files" });

    return {
      html: result.html,
      htmlPath: result.htmlPath,
      account: result.account,
      previewStyle: result.previewStyle,
      previewShellPath: result.previewShellPath,
      durationMs: result.durationMs,
      bundleRebuilt: result.bundleRebuilt,
      bundleStale: result.bundleStale,
      debugDir: result.debugDir,
      semanticHtml: result.semanticHtml,
      engine: result.engine,
    };
  },
};
