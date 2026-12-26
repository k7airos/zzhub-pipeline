import { spawn } from "child_process";
import { readFileSync } from "fs";
import { resolve } from "path";
import { flagArg, optionalArg, parseArgs, requireArg } from "../args";
import { printResult, renderWechatExport } from "../output";
import { commandError, type CommandOutcome } from "../command-outcome";
import { reportProgress } from "../monitor/recorder";
import { loadConfig, resolveConfigRelativePath } from "../config";
import { resolveMarkdownRenderer } from "../adapter-loader";
import { resolveWechatArticleTheme, WechatExportError } from "../wechat-preview";
import { resolveArticleExportEngine, type ArticleExportEngine } from "../wechat-preview/dom-export";
import { WECHAT_ALLOWED_DISPLAY_VALUES, WECHAT_ALLOWED_STYLE_PROPERTIES } from "@akairos/myno/style-config";
import * as mynoStyle from "@akairos/myno/style-config";
import { registerPreviewEntry } from "../wechat-preview/server";
import { readArticleTheme } from "../article-theme";

export interface WechatExportDiagnostics {
  engine: ArticleExportEngine;
  strippedCssWarnings: string[];
  imageCount: number;
  headingCount: number;
  externalImageCount: number;
  charCount: number;
  /** 仅在样式配置声明了动效时给出。 */
  motion?: WechatMotionDiagnostics;
}

export interface WechatMotionDiagnostics {
  headerBanners: number;
  headingBadges: number;
  motionDividers: number;
  quoteMotions: number;
  easterEggs: number;
  svgBytes: number;
  warnings: string[];
}

/** 只取诊断所需字段，不依赖所装 myno 版本的类型。 */
interface DeclaredMotion {
  numberedHeadings?: boolean;
  headerBanner?: { enabled?: boolean; brand?: string };
  headingBadge?: { enabled?: boolean };
  motionDivider?: { enabled?: boolean };
  quoteMotion?: { enabled?: boolean; variant?: string };
  easterEgg?: { enabled?: boolean };
}

/** 超过后手机端首屏和滚动会变慢，也会挤占正文体积，仅提醒不拦截。 */
const MOTION_SIZE_HINT_BYTES = 45 * 1024;
const UPGRADE_HINT = "请确认 markdownRenderer 使用支持动效的 @akairos/myno";

/** 组件键 → 诊断字段、中文名，以及声明了却没有导出时最可能的原因。 */
const MOTION_COMPONENTS = {
  headerBanner: { count: "headerBanners", name: "页首横幅", missing: UPGRADE_HINT },
  headingBadge: { count: "headingBadges", name: "标题徽章", missing: `正文没有二级标题；若有，${UPGRADE_HINT}` },
  motionDivider: { count: "motionDividers", name: "分割线", missing: `正文没有 --- 分割线；若有，${UPGRADE_HINT}` },
  quoteMotion: { count: "quoteMotions", name: "引用微动效", missing: `正文没有引用块或提示卡；若有，${UPGRADE_HINT}` },
  easterEgg: { count: "easterEggs", name: "彩蛋条", missing: UPGRADE_HINT },
} as const;

/** 公众号会剥掉脚本、样式表和 id；动效 SVG 出现依赖它们的写法即视为不安全。 */
export function buildMotionDiagnostics(html: string, structure: DeclaredMotion | undefined): WechatMotionDiagnostics | undefined {
  const isOn = (key: keyof typeof MOTION_COMPONENTS) => {
    const config = structure?.[key];
    if (!config || config.enabled === false) return false;
    if (key === "headingBadge") return !!structure?.numberedHeadings;
    return key !== "quoteMotion" || structure?.quoteMotion?.variant !== "none";
  };
  const declared = (Object.keys(MOTION_COMPONENTS) as Array<keyof typeof MOTION_COMPONENTS>).filter(isOn);
  if (!declared.length) return undefined;

  const svgs = html.match(/<svg\b[\s\S]*?<\/svg>/gi) ?? [];
  const bytes = (items: string[]) => items.reduce((sum, svg) => sum + Buffer.byteLength(svg), 0);
  const of = (key: string) => svgs.filter((svg) => svg.slice(0, svg.indexOf(">")).includes(` data-motion="${key}"`));
  const counts = { headerBanners: 0, headingBadges: 0, motionDividers: 0, quoteMotions: 0, easterEggs: 0 };
  const warnings: string[] = [];
  const sizes: Array<{ name: string; count: number; bytes: number }> = [];
  for (const key of declared) {
    const { count, name, missing } = MOTION_COMPONENTS[key];
    const items = of(key);
    counts[count] = items.length;
    sizes.push({ name, count: items.length, bytes: bytes(items) });
    if (!items.length) warnings.push(`已声明 ${key} 但未导出：${missing}`);
  }
  // 去掉文字和 aria-label，用户文案里出现 id= 之类的字样不算。
  const markup = svgs.map((svg) => svg.replace(/\saria-label="[^"]*"/g, "").replace(/>[^<]+</g, "><"));
  if (markup.some((svg) => /<(?:script|style|foreignObject|use|image)\b|\s(?:id|on\w+|(?:xlink:)?href)\s*=|url\(|begin="[^"]*\.[a-z]/i.test(svg))) {
    warnings.push("动效 SVG 含公众号会剥离的脚本、样式表、id 或引用");
  }
  if (isOn("headerBanner") && mynoStyle.BRAND_PLACEHOLDER && structure?.headerBanner?.brand === mynoStyle.BRAND_PLACEHOLDER) {
    warnings.push(`headerBanner.brand 仍是套装示例「${mynoStyle.BRAND_PLACEHOLDER}」，发布前请改成真实名称`);
  }
  const svgBytes = bytes(svgs);
  if (svgBytes > MOTION_SIZE_HINT_BYTES) {
    const largest = sizes.sort((a, b) => b.bytes - a.bytes)[0]!;
    warnings.push(`动效共 ${(svgBytes / 1024).toFixed(1)} KB，建议控制在 45 KB 内；占用最多的是${largest.name}（${largest.count} 个，${(largest.bytes / 1024).toFixed(1)} KB），可减少数量或换更轻的风格`);
  }
  return { ...counts, svgBytes, warnings };
}

const ALLOWED_STYLE_SET = new Set<string>(WECHAT_ALLOWED_STYLE_PROPERTIES);
const ALLOWED_DISPLAY_SET = new Set<string>(WECHAT_ALLOWED_DISPLAY_VALUES);

export function collectStrippedCssWarnings(css: string): string[] {
  if (!css.trim()) return [];
  const warnings = new Set<string>();
  const uncommented = css.replace(/\/\*[\s\S]*?\*\//g, "");

  for (const match of uncommented.matchAll(/\{([^{}]*)\}/g)) {
    const block = match[1] ?? "";
    for (const rawDecl of block.split(";")) {
      const colon = rawDecl.indexOf(":");
      if (colon <= 0) continue;
      const prop = rawDecl.slice(0, colon).trim().toLowerCase();
      const val = rawDecl.slice(colon + 1).replace(/!important/gi, "").trim().toLowerCase();
      if (!prop || prop.startsWith("--")) continue;
      if (!ALLOWED_STYLE_SET.has(prop)) {
        warnings.add(`Property "${prop}" is not in the WeChat allowlist and will be stripped`);
        continue;
      }
      if (prop === "display" && val && !ALLOWED_DISPLAY_SET.has(val)) {
        warnings.add(`display: "${val}" is not supported by WeChat and will be stripped`);
      }
    }
  }
  return [...warnings];
}

export function buildWechatExportDiagnostics(input: {
  engine: ArticleExportEngine;
  html: string;
  semanticHtml?: string;
  customCssText?: string;
  structure?: DeclaredMotion;
}): WechatExportDiagnostics {
  const imgTags = [...input.html.matchAll(/<img\b[^>]*>/gi)];
  const imageCount = imgTags.length;
  let externalImageCount = 0;
  for (const [tag] of imgTags) {
    const srcMatch = tag.match(/\b(?:data-src|src)=["']([^"']+)["']/i);
    const src = srcMatch?.[1]?.trim() ?? "";
    if (/^https?:\/\//i.test(src)) {
      externalImageCount += 1;
    }
  }

  const headingSource = input.semanticHtml ?? input.html;
  const headingCount = (headingSource.match(/<h[1-6]\b/gi) ?? []).length;

  const plainText = input.html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, "")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  const motion = buildMotionDiagnostics(input.html, input.structure);
  return {
    engine: input.engine,
    strippedCssWarnings: collectStrippedCssWarnings(input.customCssText ?? ""),
    imageCount,
    headingCount,
    externalImageCount,
    charCount: plainText.length,
    ...(motion ? { motion } : {}),
  };
}

const CSS_DEMO = `
Custom CSS is cascaded after the built-in theme and converted to conservative
inline styles. Use semantic selectors or stable data-wechat-node hooks.

Example custom.css:

  /* Tweak headings */
  h1 { color: #1a1a2e; font-size: 22px; }
  h2 { color: #333; border-bottom: 1px solid #eee; }

  /* Wider paragraph spacing */
  p { margin: 1.2em 0; line-height: 2; }

  /* Subtle blockquote */
  blockquote {
    border-left: 3px solid #b35d85;
    background: #fdf6f9;
    padding: 8px 14px;
  }
`.trim();

export function resolveWechatExportCustomCss(
  cliCustomCss: string | undefined,
  accountCustomCss: string | null | undefined,
  cwd: string = process.cwd(),
  configPath?: string,
): string | null {
  return cliCustomCss
    ? resolve(cwd, cliCustomCss)
    : resolveConfigRelativePath(accountCustomCss, configPath);
}

async function openUrl(url: string): Promise<void> {
  const opener =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "cmd"
        : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    spawn(opener, args, { detached: true, stdio: "ignore" }).unref();
  } catch {
    // non-fatal
  }
}

export async function wechatExport(args: string[]): Promise<void | CommandOutcome> {
  const parsed = parseArgs(args);

  if (parsed.help) {
    console.log(`
Usage: zzhub-pipeline wechat-export [options]

Options:
  --markdown           Path to markdown file (required)
  --out                Path to exported html file (required)
  --account            Account/theme key (optional; default: default)
  --title              Page title for the render shell (optional)
  --preview-shell-out  Path to exact final-HTML preview (optional)
  --article-theme      Standalone Studio JSON or local article theme package (optional)
  --summary-only       Omit HTML from stdout; still write the complete output file
  --custom-css         CSS override path; replaces account customCss (optional)
  --engine             Export engine: dom | chrome (overrides PIPELINE_ARTICLE_EXPORT_ENGINE)
  --diagnostics        Include export diagnostics in JSON output
  --timeout-ms         Real browser wait limit in ms (default: 15000)
  --debug-dir          Write intermediate artifacts for debugging (optional)
  --preview            Register result with local preview server (default: true)
  --no-preview         Do not register with preview server
  --preview-auto-start Auto-start preview server if needed (default: true)
  --open               Open preview URL in browser after export

${CSS_DEMO}
`.trim());
    return;
  }

  const markdownPath = requireArg(parsed, "markdown", "markdown file path");
  const outPath = requireArg(parsed, "out", "html output path");
  const account = optionalArg(parsed, "account") ?? "default";
  const title = optionalArg(parsed, "title");
  const previewShellOutPath = optionalArg(parsed, "preview-shell-out");
  const cliCustomCss = optionalArg(parsed, "custom-css");
  const engineArg = optionalArg(parsed, "engine");
  const engineOverride: ArticleExportEngine | undefined = engineArg !== undefined
    ? resolveArticleExportEngine(process.env, engineArg)
    : undefined;
  const includeDiagnostics = flagArg(parsed, "diagnostics");
  const timeoutRaw = optionalArg(parsed, "timeout-ms");
  const timeoutMs = timeoutRaw ? Number(timeoutRaw) : undefined;
  const debugDir = optionalArg(parsed, "debug-dir");
  const noPreview = flagArg(parsed, "no-preview");
  // Default true unless --no-preview or --preview=false
  const previewExplicit = parsed.preview;
  const preview =
    !noPreview &&
    previewExplicit !== false &&
    previewExplicit !== "false";
  const previewAutoStartExplicit = parsed["preview-auto-start"];
  const previewAutoStart =
    previewAutoStartExplicit !== false &&
    previewAutoStartExplicit !== "false";
  const open = flagArg(parsed, "open");

  const config = loadConfig();
  const wxAccount = config.wx.accounts[account] ?? config.wx.accounts[config.wx.defaultAccount];
  const articleThemeArg = optionalArg(parsed, "article-theme");
  const articleThemePath = articleThemeArg ? resolve(articleThemeArg) : resolveConfigRelativePath(wxAccount?.articleTheme);
  // 独立配置替代账号样式；显式 CSS 参数仍可覆盖本次导出。
  const loadedArticleTheme = articleThemePath ? await readArticleTheme(articleThemePath) : null;
  const standalone = loadedArticleTheme ? loadedArticleTheme.manifest.css !== undefined : false;
  const customCss = resolveWechatExportCustomCss(
    cliCustomCss,
    standalone ? null : wxAccount?.customCss,
  );
  const markdownRenderer = await resolveMarkdownRenderer(config);

  const displayTitle = title ?? "Wechat Preview Export";

  try {
    const result = await markdownRenderer.render({
      onProgress: reportProgress,
      markdownPath,
      outPath,
      account,
      title,
      previewShellOutPath,
      customCss,
      articleThemePath,
      themeOverrides: standalone ? undefined : wxAccount?.theme,
      timeoutMs: timeoutMs !== undefined && Number.isFinite(timeoutMs) ? timeoutMs : undefined,
      debugDir: debugDir ? resolve(process.cwd(), debugDir) : undefined,
      ...(engineOverride ? { engine: engineOverride } : {}),
    });

    let preview_url: string | undefined;
    let preview_dashboard_url: string | undefined;
    let preview_register_error: string | undefined;

    if (preview) {
      const reg = await registerPreviewEntry(
        {
          title: displayTitle,
          account: result.account,
          status: "success",
          duration_ms: result.durationMs ?? 0,
          markdown_path: resolve(process.cwd(), markdownPath),
          html_path: result.htmlPath,
          preview_style: result.previewStyle,
          html: result.html,
          debug: {
            bundle_rebuilt: result.bundleRebuilt,
            bundle_stale: result.bundleStale,
            debug_dir: result.debugDir,
          },
        },
        { autoStart: previewAutoStart },
      );
      if (reg.ok) {
        preview_url = reg.preview_url;
        preview_dashboard_url = reg.dashboard_url;
        if (open && preview_url) await openUrl(preview_url);
      } else {
        preview_register_error = reg.error;
        console.warn(`微信预览登记失败：${reg.error || "未知原因"}`);
      }
    }

    // Keep semanticHtml out of default CLI output (large); it still lands in --debug-dir.
    const { semanticHtml, ...resultRest } = result;
    const effectiveEngine = result.engine ?? engineOverride ?? resolveArticleExportEngine();
    const diagnostics = includeDiagnostics
      ? buildWechatExportDiagnostics({
          engine: effectiveEngine,
          html: result.html,
          semanticHtml,
          structure: resolveWechatArticleTheme(account, wxAccount?.theme, loadedArticleTheme).structure,
          customCssText: [
            loadedArticleTheme?.css ?? "",
            customCss ? readFileSync(customCss, "utf-8") : "",
          ].filter(Boolean).join("\n\n"),
        })
      : undefined;
    printResult(
      {
        ...resultRest,
        ...(flagArg(parsed, "summary-only") ? { html: undefined } : {}),
        ...(diagnostics ? { diagnostics } : {}),
        preview_url,
        preview_dashboard_url,
        preview_register_error,
      },
      renderWechatExport,
    );
  } catch (error) {
    if (preview && error instanceof WechatExportError) {
      const reg = await registerPreviewEntry(
        {
          title: error.title ?? displayTitle,
          account: error.account,
          status: "failed",
          duration_ms: error.durationMs,
          markdown_path: error.markdownPath,
          error: error.message,
          error_kind: error.kind,
          debug: error.debug,
        },
        { autoStart: previewAutoStart },
      );
      if (reg.ok) {
        printResult(
          {
            ok: false,
            error: error.message,
            error_kind: error.kind,
            duration_ms: error.durationMs,
            debug: error.debug,
            preview_url: reg.preview_url,
            preview_dashboard_url: reg.dashboard_url,
          },
          renderWechatExport,
        );
        if (open && reg.preview_url) await openUrl(reg.preview_url);
        return { status: "failed", errors: [commandError(error, error.kind)] };
      }
    }
    throw error;
  }
}
