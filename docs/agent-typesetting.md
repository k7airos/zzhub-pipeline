# Agent 正文与封面排版指南

本文面向开发者与 Coding Agent（基线：Pipeline `0.25.0`、`@akairos/myno@0.4.8`、`@akairos/typeset-studio@0.5.1`），说明如何通过命令行以**零浏览器依赖、可机读、可校验**的方式完成微信公众号文章排版与封面/贴图设计，而不必手动拼装未校验的 JSON 或依赖桌面 GUI。

> 官方 Agent Skills 已收录于 [`kairos-skills`](https://github.com/k7airos/kairos-skills)：正文样式设计使用 **`zzhub-article-design`**，封面与贴图设计使用 **`zzhub-typeset-design`**。

---

## 1. 正文主题：`zzp article-theme`

`zzp article-theme` 提供主题元数据发现、脚手架初始化与离线校验能力，均输出标准 JSON。

### 1.1 查看内置预设（`--presets`）

直接从 `@akairos/myno/style-config` 导出内置 `stylePacks`、`colorPalettes`、`syntaxCategories` 以及默认 `editorVars` / `exportTheme`：

```bash
zzp article-theme --presets
```

Agent 可据此选择 `pack`（如 `rouge`、`slate`、`paper`）和 `palette`（如 `forest-sage`、`slate-indigo`），避免臆造 ID 或变量名。

### 1.2 查询 Schema 与安全边界（`--schema`）

输出 `ArticleThemeSchema` 的 JSON Schema、微信允许内联的 CSS 属性白名单（`allowedStyleProperties`）、稳定 DOM 钩子（`dataWechatNodes`）及 CSS 安全规则（`cssSafetyRules`）：

```bash
zzp article-theme --schema
```

关键边界：
- 禁止 `url()`、`@import`、`image-set()`、`expression()` 及 CSS 反斜杠转义；
- `editorVars` 键名必须匹配 `^--[a-zA-Z0-9_-]+$`；
- `css` 上限 256,000 字符，`headerImageUrl`（内嵌 base64 Data URL）上限 6,990,550 字符；
- 布局仅使用微信支持的 `block` / `inline` / `inline-block` / `table` 等，不使用 `flex` / `grid`。

### 1.3 初始化独立主题 JSON（`--init`）

按预设组合生成可通过 `readArticleTheme()` 校验的独立 `wechat-style.json`：

```bash
zzp article-theme \
  --init ./wechat-style.json \
  --pack slate \
  --palette forest-sage \
  --id my-editorial \
  --name "编辑部周刊" \
  --footer "公众号 · 示例专栏"
```

### 1.4 校验与安装（`--path` / `--install`）

修改 `wechat-style.json` 或目录模板包后，用 `--path` 做完整静态与安全校验，可选 `--install` 复制到内容寻址的本地模板库：

```bash
zzp article-theme --path ./wechat-style.json
zzp article-theme --path ./wechat-style.json --install ./article-themes
```

---

## 2. 导出与诊断：`zzp wechat-export`

Agent 调试文章排版时，推荐使用 `--engine dom --diagnostics --no-preview`：
- `--engine dom|chrome`：显式覆盖本次导出的引擎（优先于环境变量 `PIPELINE_ARTICLE_EXPORT_ENGINE`）。`dom` 在独立 Bun 子进程中使用 happy-dom 运行同一导出 bundle，无需安装或启动 Chrome；
- `--diagnostics`：在输出 JSON 中附带 `diagnostics` 诊断摘要，便于自动检查被微信过滤的 CSS 与内容结构。

```bash
zzp wechat-export \
  --markdown ./article.md \
  --out ./article.html \
  --article-theme ./wechat-style.json \
  --engine dom \
  --diagnostics \
  --summary-only \
  --no-preview
```

`diagnostics` 字段说明：

| 字段 | 说明 |
| --- | --- |
| `engine` | 实际执行的导出引擎（`dom` 或 `chrome`） |
| `strippedCssWarnings` | 自定义/主题 CSS 中不在微信白名单或使用不支持 `display` 值的告警列表 |
| `imageCount` | 导出 HTML 中的 `<img>` 总数 |
| `headingCount` | 正文标题（`h1`–`h6`）数量 |
| `externalImageCount` | 使用 `http://` 或 `https://` 外链的图片数量 |
| `charCount` | 去除标签后的可见正文字数 |

---

## 3. 封面与贴图：`typeset` CLI（`@akairos/typeset-studio`）

当需要为文章生成自适应头图（`3.35:1` / `2.35:1` / `1:1`）或贴图卡片时，可使用 Typeset Studio CLI 闭环：

```bash
# 1. 查看可用模板、槽位与字体
typeset inspect

# 2. 初始化可编辑的模板/渲染配置
typeset init --out ./cover-config.json

# 3. 校验配置合法性
typeset validate ./cover-config.json

# 4. 渲染并输出微信 2.35:1 / 1:1 裁切参考线，便于视觉复核
typeset render ./cover-config.json --out ./cover.png --crop-guides

# 5. 保存或更新模板槽位（如封面底图、角标）
typeset templates save --id my-cover --file ./cover-config.json
typeset templates set-slot --id my-cover --slot coverImage --path ./hero.jpg
```

---

## 4. 推荐 Agent 闭环

1. **发现**：`zzp article-theme --presets` + `zzp article-theme --schema`
2. **生成**：`zzp article-theme --init ./theme.json --pack ... --palette ...`
3. **微调与校验**：按需编辑 `theme.json`，运行 `zzp article-theme --path ./theme.json`
4. **导出与自检**：`zzp wechat-export --markdown ./post.md --out ./out.html --article-theme ./theme.json --engine dom --diagnostics --summary-only --no-preview`，确认 `strippedCssWarnings` 为空
5. **封面与发布**：用 `typeset` 生成封面并通过 `zzp init` / `zzp ingest-handoff` 进入标准 `status → next_action` 发布流水线（更新已有草稿可在 `workflow_handoff` 中传入 `existing_draft_media_id`）
