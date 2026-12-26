/** 公众号动效组件：声明校验、与 myno 规格一致、旧样式不变、诊断，以及剥掉 id 后的真实点击行为。 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import * as mynoStyle from "@akairos/myno/style-config";
import { ArticleThemeSchema, readArticleTheme } from "../article-theme";
import { buildMotionDiagnostics } from "../commands/wechat-export";
import { dumpReadyHtml } from "../imgx/chrome-render";
import { findChrome } from "../imgx/runtime";
import { MotionStructureSchema, PipelineConfigSchema } from "../schema/config";
import { exportMarkdownToWechatHtml } from "./index";

const examplePath = join(import.meta.dir, "../../examples/article-motion");
const chromePath = findChrome();
/** 渲染由 myno 提供；安装的版本尚不支持动效时跳过导出用例。 */
const mynoSupportsMotion = "MOTION_SPEC" in mynoStyle;

const theme = (structure: Record<string, unknown>) => ({
  schemaVersion: 1, engineVersion: 1, id: "motion", name: "Motion", version: "1.0.0", css: "",
  structure: { numberedHeadings: true, ...structure },
});
const headerBanner = { brand: "测试号", slogans: ["第一句", "第二句"], clickReveal: { text: "弹出的话", durationSeconds: 1.5 } };
const cards = [{ label: "一", text: "第一张卡片" }, { text: "第二张卡片" }, { text: "第三张卡片" }];

/** 模拟公众号：id、class、data-*、事件属性、脚本和样式表都会消失。 */
function stripLikeWechat(html: string): string {
  return html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/\s(?:id|class|data-[\w-]+|on\w+)="[^"]*"/gi, "");
}

const svgsOf = (html: string) => html.match(/<svg\b[\s\S]*?<\/svg>/g) ?? [];

describe("motion declaration", () => {
  test("accepts the bundled example and minimal settings", async () => {
    const { manifest } = await readArticleTheme(join(examplePath, "wechat-style.json"));
    expect(Object.keys(MotionStructureSchema.shape).every((key) => key in manifest.structure)).toBe(true);
    for (const file of await readdir(join(examplePath, "presets"))) await readArticleTheme(join(examplePath, "presets", file));
    expect(ArticleThemeSchema.safeParse(theme({ headingBadge: {}, easterEgg: { cards } })).success).toBe(true);
    const account = PipelineConfigSchema.parse({ wx: { accounts: { default: { theme: { structure: { easterEgg: { cards } } } } } } });
    expect(account.wx.accounts.default!.theme.structure?.easterEgg?.cards).toEqual(cards);
  });

  test("leaves themes without motion unchanged", () => {
    const parsed = ArticleThemeSchema.parse(theme({}));
    expect(Object.keys(parsed.structure)).toEqual(["numberedHeadings", "headingLabel", "quoteLabel", "headerImage"]);
  });

  test.skipIf(!mynoSupportsMotion)("stays in step with the myno field spec", () => {
    type Json = { type?: string; enum?: string[]; properties?: Record<string, Json>; required?: string[]; items?: Json; minItems?: number; maxItems?: number; minimum?: number; maximum?: number };
    const compare = (path: string, fields: Record<string, mynoStyle.MotionField>, schema: Json, extra: string[] = []) => {
      expect({ path, keys: Object.keys(schema.properties!).sort() }).toEqual({ path, keys: [...Object.keys(fields), ...extra].sort() });
      expect({ path, required: schema.required ?? [] }).toEqual({ path, required: Object.keys(fields).filter((key) => fields[key]!.required) });
      for (const [key, field] of Object.entries(fields)) {
        const at = `${path}.${key}`;
        const json = schema.properties![key]!;
        if (field.type === "enum") expect({ at, options: json.enum }).toEqual({ at, options: Object.keys(field.options) });
        if (field.type === "number") expect({ at, range: [json.minimum, json.maximum] }).toEqual({ at, range: [field.min, field.max] });
        if (field.type === "texts" || field.type === "cards") expect({ at, range: [json.minItems, json.maxItems] }).toEqual({ at, range: [field.min, field.max] });
        if (field.type === "cards") compare(at, field.fields, json.items!);
        if (field.type === "group") compare(at, field.fields, json);
      }
    };
    const root = z.toJSONSchema(MotionStructureSchema) as Json;
    for (const key of mynoStyle.MOTION_KEYS) compare(key, mynoStyle.MOTION_SPEC[key].fields, root.properties![key]!, ["enabled"]);
    expect(Object.keys(root.properties!)).toEqual([...mynoStyle.MOTION_KEYS]);
  });

  test.skipIf(!mynoSupportsMotion)("accepts every preset and the same text widths as myno", () => {
    for (const { structure } of mynoStyle.MOTION_PRESETS) expect(ArticleThemeSchema.safeParse(theme(structure as Record<string, unknown>)).success).toBe(true);
    const fits = (units: number, structure: (text: string) => Record<string, unknown>) => {
      expect(ArticleThemeSchema.safeParse(theme(structure("字".repeat(units)))).success).toBe(true);
      expect(ArticleThemeSchema.safeParse(theme(structure("字".repeat(units + 1)))).success).toBe(false);
    };
    fits(10, (brand) => ({ headerBanner: { brand } }));
    fits(16, (subtitle) => ({ headerBanner: { brand: "a", subtitle } }));
    fits(16, (slogan) => ({ headerBanner: { brand: "a", slogans: [slogan, "b"] } }));
    fits(18, (text) => ({ headerBanner: { brand: "a", clickReveal: { text } } }));
    fits(10, (boostLabel) => ({ motionDivider: { boostLabel } }));
    fits(24, (text) => ({ easterEgg: { cards: [{ text }, { text: "b" }] } }));
  });

  test.each([
    ["badge without numbering", { numberedHeadings: false, headingBadge: {} }],
    ["unknown badge field", { headingBadge: { colour: "#ffffff" } }],
    ["unsupported shape", { headingBadge: { shape: "star" } }],
    ["non-hex color", { headingBadge: { background: "url(#x)" } }],
    ["banner without a brand", { headerBanner: { variant: "terminal" } }],
    ["one slogan", { headerBanner: { brand: "a", slogans: ["一"] } }],
    ["five slogans", { headerBanner: { brand: "a", slogans: Array(5).fill("一") } }],
    ["reveal without text", { headerBanner: { brand: "a", clickReveal: { header: "x" } } }],
    ["reveal that stays too long", { headerBanner: { brand: "a", clickReveal: { text: "x", durationSeconds: 7 } } }],
    ["unknown divider", { motionDivider: { variant: "star" } }],
    ["quote color name", { quoteMotion: { accentColor: "red" } }],
    ["single card", { easterEgg: { cards: cards.slice(0, 1) } }],
    ["seven cards", { easterEgg: { cards: Array(7).fill({ text: "卡" }) } }],
    ["empty text", { easterEgg: { cards: [{ text: " " }, { text: "b" }] } }],
    ["text that cannot fit one line", { easterEgg: { cards: [{ text: "字".repeat(25) }, { text: "b" }] } }],
    ["reset out of range", { easterEgg: { cards, resetSeconds: 60 } }],
    ["double-click window out of range", { easterEgg: { cards, doubleClickSeconds: 3 } }],
  ])("rejects %s", (_name, structure) => {
    expect(ArticleThemeSchema.safeParse(theme(structure)).success).toBe(false);
  });
});

describe("motion diagnostics", () => {
  test("is omitted without motion and warns when the renderer produced nothing", () => {
    expect(buildMotionDiagnostics("<p></p>", { numberedHeadings: true })).toBeUndefined();
    expect(buildMotionDiagnostics("<p></p>", { numberedHeadings: true, headingBadge: { enabled: false } })).toBeUndefined();
    const missing = buildMotionDiagnostics("<p></p>", { numberedHeadings: true, headingBadge: {}, easterEgg: {} })!;
    expect(missing).toMatchObject({ headingBadges: 0, easterEggs: 0 });
    expect(missing.warnings.length).toBe(2);
  });

  const badge = (content: string, attributes = "") => `<svg data-motion="headingBadge"${attributes}>${content}</svg>`;
  const declared = { numberedHeadings: true, headingBadge: {} };

  test("flags markup that depends on ids but not negative delays or article text", () => {
    for (const unsafe of [badge("", ' id="a"'), badge('<animate begin="a.click"></animate>'), badge('<g clip-path="url(#a)"></g>')]) {
      expect(buildMotionDiagnostics(unsafe, declared)!.warnings).toEqual(["动效 SVG 含公众号会剥离的脚本、样式表、id 或引用"]);
    }
    expect(buildMotionDiagnostics(badge('<animate begin="-1.25s"></animate><text>用 id="a" 查找</text>', ' aria-label="a id=1"'), declared)!.warnings).toEqual([]);
  });

  test("hints at the largest component above 45 KB", () => {
    const heavy = badge(`<path d="${"M0 0".repeat(1000)}"></path>`);
    expect(buildMotionDiagnostics(heavy.repeat(10), declared)!.warnings).toEqual([]);
    expect(buildMotionDiagnostics(heavy.repeat(12), declared)!.warnings).toEqual([expect.stringMatching(/建议控制在 45 KB 内；占用最多的是标题徽章（12 个/)]);
  });

  test.skipIf(!mynoSupportsMotion)("reminds about the sample brand name", () => {
    const html = '<svg data-motion="headerBanner"></svg>';
    expect(buildMotionDiagnostics(html, { headerBanner: { brand: mynoStyle.BRAND_PLACEHOLDER } })!.warnings[0]).toContain("改成真实名称");
    expect(buildMotionDiagnostics(html, { headerBanner: { brand: "真实名称" } })!.warnings).toEqual([]);
  });
});

describe.skipIf(!mynoSupportsMotion)("motion export", () => {
  let tempDir: string;
  beforeAll(async () => { tempDir = await mkdtemp(join(tmpdir(), "zzhub-motion-")); });
  afterAll(async () => { await rm(tempDir, { recursive: true, force: true }); });

  const ARTICLE = '## 第一节\n\n正文 <svg id="x"></svg>。\n\n> 引用。\n\n---\n\n## 第二节\n\n> [!TIP] 建议\n> 提示。\n\n结尾。';
  async function exportTheme(name: string, structure: Record<string, unknown>, engine: "dom" | "chrome" = "dom", markdown = ARTICLE) {
    const markdownPath = join(tempDir, `${name}.md`);
    const articleThemePath = join(tempDir, `${name}.json`);
    await writeFile(markdownPath, markdown);
    await writeFile(articleThemePath, JSON.stringify(theme(structure)));
    return (await exportMarkdownToWechatHtml({
      markdownPath, articleThemePath, outPath: join(tempDir, `${name}.${engine}.html`), account: "default", engine,
    })).html;
  }

  // 基线由加入动效之前的 myno 0.4.8 生成；有意调整正文样式时重新生成。
  test("exports themes without motion byte for byte as before", async () => {
    const fixtures = join(import.meta.dir, "fixtures");
    const markdown = await readFile(join(fixtures, "legacy-structure.md"), "utf8");
    const golden = JSON.parse(await readFile(join(fixtures, "legacy-structure.json"), "utf8"));
    const numbered = { headingLabel: "Part", quoteLabel: "摘录", calloutPresets: { tip: { title: "建议", icon: "✨" } } };
    const disabled = Object.fromEntries(mynoStyle.MOTION_KEYS.map((key) => [key, { enabled: false, ...(key === "easterEgg" ? { cards } : key === "headerBanner" ? { brand: "a" } : {}) }]));
    expect(await exportTheme("legacy-plain", { numberedHeadings: false }, "dom", markdown)).toBe(golden.plain);
    expect(await exportTheme("legacy-numbered", numbered, "dom", markdown)).toBe(golden.numbered);
    expect(await exportTheme("legacy-disabled", { ...numbered, ...disabled }, "dom", markdown)).toBe(golden.numbered);
  }, 30_000);

  test("places every component and keeps working after WeChat strips ids", async () => {
    const structure = { headerBanner, headingBadge: { decoration: "equalizer" }, motionDivider: {}, quoteMotion: {}, easterEgg: { label: "署名", cards } };
    const html = await exportTheme("safe", structure);
    const stripped = stripLikeWechat(html);
    // 清洗前后只少了诊断用的 data-motion，说明没有依赖任何会被剥掉的内容。
    expect([...svgsOf(stripped)]).toEqual([...svgsOf(html)].map((svg) => svg.replace(/ data-motion="\w+"/, "")));
    expect([...html.matchAll(/data-motion="(\w+)"/g)].map((match) => match[1]!)).toEqual(
      ["headerBanner", "headingBadge", "quoteMotion", "motionDivider", "headingBadge", "quoteMotion", "easterEgg"]);
    expect(stripped).toContain(">01</text>");
    expect(stripped).toContain(">02</text>");
    expect(stripped).not.toMatch(/<script|\sid=|begin="[^"]*\.[a-z]/i);
    expect(buildMotionDiagnostics(html, MotionStructureSchema.extend({ numberedHeadings: z.literal(true) }).parse({ ...structure, numberedHeadings: true }))).toMatchObject(
      { headerBanners: 1, headingBadges: 2, motionDividers: 1, quoteMotions: 2, easterEggs: 1, warnings: [] });
  }, 20_000);

  test.skipIf(!chromePath)("renders identical motion in both engines and responds to real clicks", async () => {
    const structure = {
      headerBanner, headingBadge: { clickMotion: "spin" }, motionDivider: { variant: "boost-bar", label: "继续", boostLabel: "加速" },
      quoteMotion: {}, easterEgg: { cards, resetSeconds: 2 },
    };
    const [dom, chrome, single] = await Promise.all([
      exportTheme("click", structure), exportTheme("click-chrome", structure, "chrome"),
      exportTheme("click-single", { easterEgg: { cards, resetSeconds: 2, trigger: "single-click", transition: "split-door" } }),
    ]);
    expect(svgsOf(chrome)).toEqual(svgsOf(dom));

    const page = `<!doctype html><html><head><meta charset="utf-8"></head><body>${stripLikeWechat(dom)}${stripLikeWechat(single)}<script>
      const svgs = [...document.querySelectorAll("svg")];
      // 暂停动画时钟，由测试推进时间，结果不受机器快慢影响。
      for (const svg of svgs) svg.pauseAnimations();
      const wait = async (ms) => {
        for (const svg of svgs) svg.setCurrentTime(svg.getCurrentTime() + ms / 1000);
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      };
      const [banner, badge, , divider] = svgs;
      const [double, single] = svgs.filter((svg) => svg.getAttribute("aria-label").includes("复位"));
      const tap = (svg, x) => {
        svg.scrollIntoView();
        const box = svg.getBoundingClientRect(), at = { clientX: box.x + x, clientY: box.y + box.height / 2 };
        document.elementFromPoint(at.clientX, at.clientY).dispatchEvent(new MouseEvent("click", { bubbles: true, ...at }));
      };
      // 最上层、可见且位于可视区内的卡片文字；待机时没有。
      const shown = (egg) => {
        const box = egg.getBoundingClientRect();
        return [...egg.querySelectorAll("text")].filter((text) => {
          const rect = text.getBoundingClientRect();
          return getComputedStyle(text).visibility === "visible" && rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1;
        }).map((text) => text.textContent).findLast((text) => text.endsWith("卡片")) ?? "idle";
      };
      const layerOpacity = (svg, content) => {
        const text = [...svg.querySelectorAll("text")].find((item) => item.textContent === content);
        return Math.round(Number(getComputedStyle(text.closest("g[opacity]")).opacity) * 10) / 10;
      };
      window.__zzhubRenderReady = (async () => {
        const log = {};
        log.revealIdle = layerOpacity(banner, "弹出的话"); tap(banner, 100); await wait(500); log.reveal = layerOpacity(banner, "弹出的话");
        await wait(1300); log.revealGone = layerOpacity(banner, "弹出的话");
        tap(divider, 200); await wait(500); log.boost = layerOpacity(divider, "加速"); await wait(1600); log.boostGone = layerOpacity(divider, "加速");
        tap(badge, 10); await wait(120); log.spun = badge.firstElementChild.getCTM().b !== 0;
        tap(double, 100); await wait(150); log.single = shown(double);
        await wait(700); tap(double, 100); await wait(100); log.slow = shown(double);
        await wait(700);
        tap(double, 100); await wait(200); tap(double, 100); await wait(150); log.double = shown(double);
        await wait(1200); tap(double, 100); await wait(1300); log.renewed = shown(double);
        tap(double, 100); await wait(150); log.third = shown(double);
        await wait(2300); log.reset = shown(double);
        tap(single, 100); await wait(700); log.oneTap = shown(single); tap(single, 100); await wait(700); log.oneTapNext = shown(single);
        await wait(1800); log.oneTapReset = shown(single);
        const output = document.createElement("script");
        output.id = "motion-log"; output.type = "application/json"; output.textContent = JSON.stringify(log);
        document.body.append(output);
      })();
    </script></body></html>`;
    const dumped = await dumpReadyHtml({ chromePath: chromePath!, html: page, timeoutMs: 35_000 });
    expect(JSON.parse(dumped.match(/id="motion-log"[^>]*>([\s\S]*?)<\/script>/)![1]!)).toEqual({
      revealIdle: 0, reveal: 1, revealGone: 0, boost: 1, boostGone: 0, spun: true,
      single: "idle", slow: "idle", double: "第一张卡片", renewed: "第二张卡片", third: "第三张卡片", reset: "idle",
      oneTap: "第一张卡片", oneTapNext: "第二张卡片", oneTapReset: "idle",
    });
  }, 60_000);
});
