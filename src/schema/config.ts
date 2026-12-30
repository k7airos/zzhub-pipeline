/**
 * Zod schemas for PipelineConfig.
 *
 * Replaces hand-written interfaces + normalize functions + default values.
 */

import { z } from "zod";
import { CoverConfigSchema } from "./cover-theme";

// ── Helpers ───────────────────────────────────────────────────────

const trimmedNonEmptyString = (fallback: string) =>
  z.preprocess(
    (val) => (typeof val === "string" && val.trim().length > 0 ? val.trim() : undefined),
    z.string().default(fallback),
  );

const nullableTrimmedString = z.preprocess(
  (val) => {
    if (typeof val === "string") {
      const trimmed = val.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
    return val;
  },
  z.string().nullable().default(null),
);

function withObjectDefault<T extends z.ZodObject<any>>(schema: T) {
  // All fields in the schema have defaults, so parse({}) always succeeds.
  return schema.optional().default(() => schema.parse({}) as any);
}

// ── Sub-schemas ───────────────────────────────────────────────────

const WechatExportThemeOverridesSchema = z.object({
  containerStyle: z.string().optional(),
  footerText: z.string().optional(),
  footerStyle: z.string().optional(),
  fontFamily: z.string().optional(),
  bodyColor: z.string().optional(),
  mutedColor: z.string().optional(),
  h2Color: z.string().optional(),
  h3Color: z.string().optional(),
  primaryColor: z.string().optional(),
  dividerColor: z.string().optional(),
  blockquoteBorderColor: z.string().optional(),
  bodyLineHeight: z.string().optional(),
  bodyLetterSpacing: z.string().optional(),
  bodyFontSize: z.string().optional(),
  bodyParagraphSpacing: z.string().optional(),
});

const motionColor = z.string().regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, "必须为 #RGB 或 #RRGGBB 颜色");

/** 动效文字为单行 SVG，不会换行；全角字符计 1，半角计 0.56，与 myno 的排版估算一致。 */
const singleLine = (units: number) => z.string().trim().max(Math.floor(units / 0.56)).refine(
  (value) => [...value].reduce((sum, char) => sum + (char.codePointAt(0)! < 0x2e80 && !/\p{Extended_Pictographic}/u.test(char) ? 0.56 : 1), 0) <= units,
  `单行放不下，最多约 ${units} 个汉字`,
);

const motionColors = { background: motionColor.optional(), color: motionColor.optional(), accentColor: motionColor.optional() };

/**
 * 五个动效组件。字段、枚举和上下限与 @akairos/myno/style-config 的 MOTION_SPEC 一一对应，
 * 由 motion.test.ts 比对；颜色省略时继承主题。
 */
export const MotionStructureSchema = z.object({
  /** 页首动态名片横幅。 */
  headerBanner: z.object({
    enabled: z.boolean().optional(),
    variant: z.enum(["terminal", "editorial", "pulse-card", "minimal-ticker"]).optional(),
    brand: singleLine(10).min(1),
    subtitle: singleLine(16).optional(),
    slogans: z.array(singleLine(16).min(1)).min(2).max(4).optional(),
    sloganMotion: z.enum(["auto", "typewriter", "fade"]).optional(),
    icon: z.enum(["terminal", "spark", "pulse", "none"]).optional(),
    clickReveal: z.object({
      header: singleLine(16).optional(),
      text: singleLine(18).min(1),
      durationSeconds: z.number().min(1.5).max(6).optional(),
    }).strict().optional(),
    ...motionColors,
  }).strict().optional(),
  /** H2 动态编号徽章，需同时设置 numberedHeadings: true。 */
  headingBadge: z.object({
    enabled: z.boolean().optional(),
    shape: z.enum(["circle", "pill", "square", "diamond", "tag"]).optional(),
    motion: z.enum(["roll", "breathe", "pulse", "float", "flip", "none"]).optional(),
    clickMotion: z.enum(["shake", "spin", "bounce", "pop", "none"]).optional(),
    clickShake: z.boolean().optional(),
    decoration: z.enum(["none", "equalizer", "spark", "pulse-dot", "scan-bar", "chevron"]).optional(),
    ...motionColors,
  }).strict().optional(),
  /** 把 Markdown 的 --- 画成动效分割线。 */
  motionDivider: z.object({
    enabled: z.boolean().optional(),
    variant: z.enum(["boost-bar", "pulse-rail", "wave-dots", "scan-line", "spark-split"]).optional(),
    label: singleLine(10).optional(),
    boostLabel: singleLine(10).optional(),
    ...motionColors,
  }).strict().optional(),
  /** 引用标签与提示卡标题旁的小图标。 */
  quoteMotion: z.object({
    enabled: z.boolean().optional(),
    variant: z.enum(["none", "pulse-dot", "scan-bar", "spark", "equalizer"]).optional(),
    accentColor: motionColor.optional(),
  }).strict().optional(),
  /** 文末互动彩蛋条。 */
  easterEgg: z.object({
    enabled: z.boolean().optional(),
    trigger: z.enum(["double-click", "single-click"]).optional(),
    icon: z.enum(["egg", "cat", "terminal", "spark", "gift", "ticket", "none"]).optional(),
    prompt: singleLine(12).optional(),
    label: singleLine(10).optional(),
    cards: z.array(z.object({ label: singleLine(16).optional(), text: singleLine(24).min(1) }).strict()).min(2).max(6),
    resetSeconds: z.number().min(2).max(15).optional(),
    doubleClickSeconds: z.number().min(0.3).max(1).optional(),
    transition: z.enum(["wipe", "glitch-slice", "split-door", "pixel-rain", "curtain", "fade", "none"]).optional(),
    ...motionColors,
  }).strict().optional(),
});

/** 账号可保存的正文结构选项。 */
const WechatStructureOverridesSchema = z.object({
  numberedHeadings: z.boolean().optional(),
  headingLabel: z.string().optional(),
  quoteLabel: z.string().optional(),
  calloutPresets: z.record(z.string(), z.object({
    title: z.string().optional(),
    icon: z.string().optional(),
  })).optional(),
  ...MotionStructureSchema.shape,
});

const WechatThemeOverridesSchema = withObjectDefault(
  z.object({
    editorVars: z.record(z.string(), z.string()).default({}),
    exportTheme: withObjectDefault(WechatExportThemeOverridesSchema),
    syntaxPresets: z.record(z.string(), z.string()).optional(),
    structure: WechatStructureOverridesSchema.optional(),
  }),
);

const WxAccountConfigSchema = z.object({
  /**
   * Optional Chinese display name for UIs (e.g. 大号（早早集市）).
   * Config map key remains the stable account id (default / ancientone).
   * Whitespace is trimmed in normalizeConfig when soft-filling / merging.
   */
  name: z.string().default(""),
  pat: z.string().default(""),
  appId: z.string().default(""),
  appSecret: z.string().default(""),
  customCss: z.string().nullable().default(null),
  /** 账号默认的本地正文模板，未配置时保持原样式。 */
  articleTheme: z.string().nullable().optional(),
  theme: WechatThemeOverridesSchema,
});

const WxConfigSchema = withObjectDefault(
  z.object({
    baseUrl: trimmedNonEmptyString(""),
    timeout: z.preprocess(
      (val) => {
        if (typeof val === "number" && Number.isFinite(val) && val > 0) return val;
        return undefined;
      },
      z.number().default(30000),
    ),
    defaultAccount: trimmedNonEmptyString("default"),
    accounts: z.record(z.string(), WxAccountConfigSchema).default(() => ({
      default: WxAccountConfigSchema.parse({}),
    })),
  }),
);

const PipelinePathConfigSchema = withObjectDefault(
  z.object({
    workspaceRoot: nullableTrimmedString,
    postsDirName: trimmedNonEmptyString("posts"),
    postsPathPattern: trimmedNonEmptyString("{date}-{slug}"),
    blogRoot: nullableTrimmedString,
    zotepadExportHtml: nullableTrimmedString,
  }),
);

const PipelineServiceConfigSchema = withObjectDefault(
  z.object({
    zotepadBaseUrl: trimmedNonEmptyString("http://127.0.0.1:54577"),
    zotepadToken: z.string().default(""),
  }),
);

const PipelineCommandConfigSchema = withObjectDefault(
  z.object({
    blogPublish: z
      .array(z.string())
      .default(["pnpm", "publish:post"])
      .pipe(z.array(z.string()).min(1)),
  }),
);

export const ImageUploadProviderSchema = z.enum(["r2", "cos"]);

const CosConfigSchema = withObjectDefault(
  z.object({
    pat: z.string().default(""),
    baseUrl: nullableTrimmedString,
    publicBaseUrl: trimmedNonEmptyString(""),
    provider: ImageUploadProviderSchema.optional(),
  }),
);

const R2ConfigSchema = z.object({
  pat: z.string().default(""),
  baseUrl: nullableTrimmedString,
  publicBaseUrl: trimmedNonEmptyString(""),
});

/** 插件入口兼容旧字符串，专属参数由插件解释。 */
const RendererPluginConfigSchema = z.union([
  z.string(),
  z.object({
    module: z.string().trim().min(1),
    options: z.record(z.string(), z.unknown()).default({}),
  }).strict(),
]).nullable().default(null);

const PluginsConfigSchema = withObjectDefault(
  z.object({
    imageRenderer: RendererPluginConfigSchema,
    markdownRenderer: RendererPluginConfigSchema,
  }),
);

const ImgxConfigSchema = withObjectDefault(
  z.object({
    icon: z.string().nullable().default(null),
  }),
);

/** null 沿用默认，空字符串隐藏对应的 Logo 或署名。 */
const BrandingFieldsSchema = z.object({
  logo: z.string().trim().max(8192).nullable().default(null),
  footerText: z.string().max(500).nullable().default(null),
}).strict();
export const RenderBrandingSchema = BrandingFieldsSchema.extend({
  accounts: z.record(z.string(), BrandingFieldsSchema).default({}),
});
export const RenderConfigSchema = z.object({
  cover: CoverConfigSchema.prefault({}),
  branding: RenderBrandingSchema.prefault({}),
}).strict();

// ── Top-level schema ──────────────────────────────────────────────

export const PipelineConfigSchema = z.object({
  paths: PipelinePathConfigSchema,
  services: PipelineServiceConfigSchema,
  commands: PipelineCommandConfigSchema,
  wx: WxConfigSchema,
  cos: CosConfigSchema,
  r2: R2ConfigSchema.optional(),
  plugins: PluginsConfigSchema,
  imgx: ImgxConfigSchema,
  render: RenderConfigSchema.prefault({}),
});

export type PipelineConfig = z.infer<typeof PipelineConfigSchema>;

// ── Sub-type exports ──────────────────────────────────────────────

export type WxAccountConfig = z.infer<typeof WxAccountConfigSchema>;
export type WxConfig = z.infer<typeof WxConfigSchema>;
export type PipelinePathConfig = z.infer<typeof PipelinePathConfigSchema>;
export type PipelineServiceConfig = z.infer<typeof PipelineServiceConfigSchema>;
export type PipelineCommandConfig = z.infer<typeof PipelineCommandConfigSchema>;
export type CosConfig = z.infer<typeof CosConfigSchema>;
export type R2Config = z.infer<typeof R2ConfigSchema>;
export type ImageUploadProvider = z.infer<typeof ImageUploadProviderSchema>;
export type PluginsConfig = z.infer<typeof PluginsConfigSchema>;
export type ImgxConfig = z.infer<typeof ImgxConfigSchema>;
export type WechatExportThemeOverrides = z.infer<typeof WechatExportThemeOverridesSchema>;
export type WechatThemeOverrides = z.infer<typeof WechatThemeOverridesSchema>;

// ── Schema instances for reuse ────────────────────────────────────

export { WxAccountConfigSchema, WxConfigSchema, PipelinePathConfigSchema, WechatExportThemeOverridesSchema, WechatStructureOverridesSchema };
