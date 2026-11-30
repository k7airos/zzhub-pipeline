/**
 * Adapter interfaces for pluggable rendering.
 *
 * These define the contract between the zzp core pipeline and the
 * rendering subsystems (image rendering and markdown rendering).
 *
 * Built-in adapters wrap the existing imgx and wechat-preview modules.
 * User-provided adapters can replace them via config.plugins.
 */

import type { RenderAsset, RoutePrimary, WorkflowState } from "./state";
import type { MonitorProgress } from "./monitor/types";
import type { ResolvedCoverTheme } from "./schema/cover-theme";
import type { WechatThemeOverrides } from "./schema/config";

// ── Doctor check ──────────────────────────────────────────────────

export interface PipelinePluginDoctorCheck {
  name: string;
  ok: boolean;
  message?: string;
  detail?: unknown;
}

// ── Image renderer adapter ────────────────────────────────────────

/**
 * Input for image rendering. Maps to the parameters currently passed
 * to runRenderArticleCli and runRenderCardCli via CLI argv.
 */
export interface ImageRenderInput {
  /** 已解析的封面主题；旧插件可忽略。 */
  /** Studio 模板与任务素材替换，旧插件可忽略。 */
  studioTemplates?: { cover?: string; content?: string };
  templateImageOverrides?: { cover?: Record<string, string>; content?: Record<string, string> };
  coverTheme?: ResolvedCoverTheme;
  /** 可选进度通知，旧插件可忽略。 */
  onProgress?: (progress: MonitorProgress) => void;
  /** Workflow state providing context (route, metadata, etc.) */
  state: WorkflowState;

  /** Markdown body text to render */
  bodyText: string;

  /** Output directory for rendered images */
  outputDir: string;

  /** Page title */
  title: string;

  /** Route determines template selection */
  route: RoutePrimary;

  /**
   * Optional explicit page specifications.
   * For wechat-newspic: page markers, image layouts, fill ratios.
   * For wechat-article: typically empty (auto-pagination).
   */
  pageSpecs?: Array<{
    page: number;
    imageMarkers?: string[];
    imageLayout?: string | null;
    targetFillRatio?: number | null;
    note?: string | null;
  }>;

  /** Body images to embed in rendered pages */
  bodyImages?: Array<{
    marker: string;
    path: string;
  }>;

  /** Minimum number of pages (for longform) */
  minPages?: number;

  /** Maximum number of pages (0 = no limit) */
  maxPages?: number;

  /** Account-specific visual params (footer text, colors, icon) */
  accountVisualParams?: {
    footer?: string;
    bg?: string;
    highlight?: string;
    fallbackIcon?: string;
  };

  /** Theme name override */
  theme?: string;

  /** Template name override */
  template?: string;
}

/**
 * Output from image rendering.
 */
export interface ImageRenderOutput {
  /** Rendered assets (cover image + page images) */
  assets: RenderAsset[];

  /** Number of pages rendered */
  pageCount: number;

  /** Per-page summary */
  pages: Array<{
    page: number;
    imageCount: number;
    imageSources: string[];
  }>;
}

export interface ImageRenderPlugin {
  name: string;
  version?: string;

  /** Environment checks (e.g., Chrome availability) */
  doctor?: (options?: Record<string, unknown>) => Promise<PipelinePluginDoctorCheck[]>;

  /** Render images from markdown body */
  /** 专属配置作为第二个参数传入，旧插件可忽略。 */
  render: (input: ImageRenderInput, options?: Record<string, unknown>) => Promise<ImageRenderOutput>;
}

// ── Markdown renderer adapter ─────────────────────────────────────

/**
 * Input for markdown-to-HTML rendering.
 * Maps to ExportMarkdownToWechatHtmlInput from wechat-preview.
 */
export interface MarkdownRenderInput {
  /** 可选进度通知，旧插件可忽略。 */
  onProgress?: (progress: MonitorProgress) => void;
  /** Path to the markdown source file */
  markdownPath: string;

  /** Output path for the rendered HTML */
  outPath: string;

  /** WeChat account name (for theme/style selection) */
  account: string;

  /** Article title */
  title?: string;

  /** Optional path for preview shell HTML output */
  previewShellOutPath?: string;

  /** Path to custom CSS file for style overrides */
  customCss?: string | null;

  /** 可选的离线正文模板，旧插件可以忽略。 */
  articleThemePath?: string | null;

  /** Workflow state for context */
  state?: WorkflowState;

  /** Per-account theme overrides from config. Deep-merged onto hardcoded defaults. */
  themeOverrides?: Partial<WechatThemeOverrides>;

  /** Chrome virtual-time-budget in ms */
  timeoutMs?: number;

  /** Write intermediate artifacts for debugging */
  debugDir?: string;

  /** Explicit export engine override ("dom" | "chrome") */
  engine?: "chrome" | "dom";
}

/**
 * Output from markdown rendering.
 * Maps to ExportMarkdownToWechatHtmlResult from wechat-preview.
 */
export interface MarkdownRenderOutput {
  /** Rendered HTML content */
  html: string;

  /** Path to the written HTML file */
  htmlPath: string;

  /** Account used for rendering */
  account: string;

  /** CSS style used for preview */
  previewStyle: string;

  /** Path to preview shell HTML (if generated) */
  previewShellPath?: string;

  /** Wall-clock render duration */
  durationMs?: number;

  /** Whether the browser bundle was rebuilt during this render */
  bundleRebuilt?: boolean;

  /** Whether the browser bundle was stale before render */
  bundleStale?: boolean;

  /** Debug directory if requested */
  debugDir?: string;

  /** Semantic HTML from Milkdown before WeChat finalize (when available) */
  semanticHtml?: string;

  /** Export engine used for rendering */
  engine?: "chrome" | "dom";
}

export interface MarkdownRenderPlugin {
  name: string;
  version?: string;

  /** Environment checks */
  doctor?: (options?: Record<string, unknown>) => Promise<PipelinePluginDoctorCheck[]>;

  /** 工作台静态资源由插件分发，配置读写仍由宿主提供。 */
  studio?: (options?: Record<string, unknown>) => Promise<MarkdownStudioAssets>;

  /** Render markdown to WeChat-compatible HTML */
  /** 专属配置作为第二个参数传入，旧插件可忽略。 */
  render: (input: MarkdownRenderInput, options?: Record<string, unknown>) => Promise<MarkdownRenderOutput>;
}

/** root 是插件资源目录，entry 是该目录内的 HTML 相对路径。 */
export interface MarkdownStudioAssets {
  root: string;
  entry: string;
}

/** 仅提供浏览器排版资源的插件，Chrome 生命周期由 pipeline 管理。 */
export interface BrowserMarkdownRenderPlugin extends Omit<MarkdownRenderPlugin, "render"> {
  browser: (options?: Record<string, unknown>) => Promise<{ scriptPath: string }>;
}
