import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import {
  COLOR_PALETTES,
  STYLE_PACKS,
  SYNTAX_CATEGORIES,
  WECHAT_ALLOWED_DISPLAY_VALUES,
  WECHAT_ALLOWED_STYLE_PROPERTIES,
  applyColorPalette,
  applyStylePack,
  normalizeStyleConfig,
} from "@akairos/myno/style-config";
import * as mynoStyle from "@akairos/myno/style-config";
import { flagArg, optionalArg, parseArgs, requireArg } from "../args";
import { ArticleThemeSchema, readArticleTheme, snapshotArticleTheme } from "../article-theme";
import { printResult } from "../output";

const WECHAT_DATA_NODES = [
  "article",
  "blockquote",
  "bullet-list",
  "code-block",
  "code-block-body",
  "code-block-code",
  "code-language",
  "divider",
  "easter-egg",
  "external-link",
  "footer",
  "footer-text",
  "hard-break",
  "header-banner",
  "heading-1",
  "heading-2",
  "heading-3",
  "heading-4",
  "heading-5",
  "heading-6",
  "heading-badge",
  "heading-label",
  "heading-number",
  "heading-text",
  "image",
  "image-block",
  "image-caption",
  "inline-code",
  "internal-link",
  "link-marker",
  "list-item",
  "motion-divider",
  "ordered-list",
  "paragraph",
  "quote-label",
  "quote-motion",
  "reference-item",
  "references",
  "references-list",
  "references-title",
  "task-list-item",
  "task-marker",
] as const;

function sanitizeThemeId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+$/, "")
    .slice(0, 64);
  return cleaned || "custom-article-theme";
}

/** 动效套装由 myno 提供；0.4.8 及更早版本没有这个导出，按空列表处理，不影响其他命令。 */
const MOTION_PRESETS = mynoStyle.MOTION_PRESETS ?? [];

function buildSchemaOutput() {
  return {
    schema: z.toJSONSchema(ArticleThemeSchema),
    allowedStyleProperties: [...WECHAT_ALLOWED_STYLE_PROPERTIES].sort(),
    dataWechatNodes: [...WECHAT_DATA_NODES],
    cssSafetyRules: {
      maxCssLength: 256_000,
      maxVarValueLength: 8192,
      maxHeaderImageUrlLength: 6_990_550,
      editorVarNamePattern: "^--[a-zA-Z0-9_-]+$",
      forbiddenPatterns: ["\\", "@import", "url(", "image-set(", "image(", "src(", "expression("],
      allowedDisplayValues: [...WECHAT_ALLOWED_DISPLAY_VALUES].sort(),
    },
  };
}

function buildPresetsOutput() {
  const defaults = normalizeStyleConfig();
  return {
    stylePacks: STYLE_PACKS,
    colorPalettes: COLOR_PALETTES,
    syntaxCategories: SYNTAX_CATEGORIES,
    motionPresets: MOTION_PRESETS,
    editorVars: defaults.editorVars,
    exportTheme: defaults.exportTheme,
  };
}

/** 校验、安装、查询 schema/presets 或初始化离线正文模板，供 CLI、Agent 和桌面端共用。 */
export async function articleTheme(args: string[]): Promise<void> {
  const parsed = parseArgs(args);
  if (parsed.help) {
    console.log(`
Usage:
  zzp article-theme --path <Studio 独立 JSON、模板目录或 manifest.json> [--install <本地模板库>]
  zzp article-theme --schema
  zzp article-theme --presets
  zzp article-theme --init <out.json> [--pack <id>] [--palette <id>] [--motion <id>] [--id <id>] [--name <name>] [--footer <text>]

Options:
  --path       校验指定模板目录、manifest.json 或独立 wechat-style.json
  --install    与 --path 配合，复制到内容寻址的本地模板库
  --schema     输出 ArticleThemeSchema JSON Schema、允许的 CSS 属性、data-wechat-node 钩子及安全规则
  --presets    输出内置 stylePacks、colorPalettes、syntaxCategories、motionPresets 及默认 editorVars/exportTheme
  --init       按可选 pack/palette 脚手架生成可通过校验的独立 wechat-style.json
  --pack       --init 时应用的 stylePack ID
  --palette    --init 时应用的 colorPalette ID
  --motion     --init 时应用的动效套装 ID；含页首横幅的套装需把 headerBanner.brand 改成真实名称
  --id         --init 时自定义模板 ID
  --name       --init 时自定义模板显示名称
  --footer     --init 时设置文末署名（exportTheme.footerText）
`.trim());
    return;
  }

  if (flagArg(parsed, "schema")) {
    printResult(buildSchemaOutput(), (data) => JSON.stringify(data, null, 2));
    return;
  }

  if (flagArg(parsed, "presets")) {
    printResult(buildPresetsOutput(), (data) => JSON.stringify(data, null, 2));
    return;
  }

  const initPath = optionalArg(parsed, "init");
  if (initPath) {
    const packId = optionalArg(parsed, "pack");
    const paletteId = optionalArg(parsed, "palette");
    const customId = optionalArg(parsed, "id");
    const customName = optionalArg(parsed, "name");
    const footer = optionalArg(parsed, "footer");

    let style = normalizeStyleConfig();
    let selectedPack: (typeof STYLE_PACKS)[number] | undefined;
    let selectedPalette: (typeof COLOR_PALETTES)[number] | undefined;

    if (packId) {
      selectedPack = STYLE_PACKS.find((item) => item.id === packId);
      if (!selectedPack) {
        throw new Error(`Unknown style pack: ${packId}. Available: ${STYLE_PACKS.map((p) => p.id).join(", ")}`);
      }
      style = applyStylePack(style, selectedPack);
    }

    if (paletteId) {
      selectedPalette = COLOR_PALETTES.find((item) => item.id === paletteId);
      if (!selectedPalette) {
        throw new Error(`Unknown color palette: ${paletteId}. Available: ${COLOR_PALETTES.map((p) => p.id).join(", ")}`);
      }
      style = applyColorPalette(style, selectedPalette);
    }

    const motionId = optionalArg(parsed, "motion");
    const motion = MOTION_PRESETS.find((item) => item.id === motionId);
    if (motionId && !motion) {
      throw new Error(`Unknown motion preset: ${motionId}. Available: ${MOTION_PRESETS.map((p) => p.id).join(", ") || "none (upgrade @akairos/myno)"}`);
    }

    const cleanExportTheme: Record<string, string> = {};
    for (const [k, v] of Object.entries(style.exportTheme)) {
      if (typeof v === "string") cleanExportTheme[k] = v;
    }
    if (footer !== undefined) {
      cleanExportTheme.footerText = footer;
    }

    const defaultIdParts = [selectedPack?.id, selectedPalette?.id].filter(Boolean);
    const id = sanitizeThemeId(customId ?? (defaultIdParts.length ? defaultIdParts.join("-") : "custom-article-theme"));
    const defaultNameParts = [selectedPack?.name, selectedPalette?.name].filter(Boolean);
    const name = (customName?.trim() || (defaultNameParts.length ? defaultNameParts.join(" · ") : "Custom Article Theme")).slice(0, 80);
    const description = [selectedPack?.description, selectedPalette?.description].filter(Boolean).join(" / ").slice(0, 500);

    const manifest = ArticleThemeSchema.parse({
      schemaVersion: 1,
      engineVersion: 1,
      id,
      name,
      version: "1.0.0",
      description,
      editorVars: style.editorVars,
      exportTheme: cleanExportTheme,
      css: style.css ?? "",
      syntaxPresets: style.syntaxPresets,
      structure: {
        numberedHeadings: Boolean(style.structure?.numberedHeadings),
        headingLabel: style.structure?.headingLabel ?? "",
        quoteLabel: style.structure?.quoteLabel ?? "",
        headerImage: null,
        ...(style.structure?.headerImageUrl !== undefined ? { headerImageUrl: style.structure.headerImageUrl } : {}),
        ...(style.structure?.calloutPresets ? { calloutPresets: style.structure.calloutPresets } : {}),
        ...motion?.structure,
      },
    });

    const outPath = resolve(initPath);
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    const verified = await readArticleTheme(outPath);
    printResult({ ...verified.manifest, path: verified.path, hash: verified.hash });
    return;
  }

  let theme = await readArticleTheme(requireArg(parsed, "path", "template path"));
  const destination = optionalArg(parsed, "install");
  if (destination) theme = await snapshotArticleTheme(theme, destination);
  printResult({ ...theme.manifest, path: theme.path, hash: theme.hash });
}
