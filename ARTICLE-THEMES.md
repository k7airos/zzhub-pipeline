# 离线正文模板

> 本文以 Pipeline `0.25.0` 为基线；`article-theme`（含 `--presets`/`--schema`/`--init`/`--path`）、独立 JSON 和内置 myno 渲染器均已随 npm 版本提供。升级旧版本后，可用 `zzp --help`、`zzp article-theme --help` 和 `zzp wechat-export --help` 核对命令。

Pipeline 保持 MIT 开源。正文排版、本地模板包、customCss 和渲染插件不要求登录或会员。付费模板由各作者单独交付、单独授权，不包含在此仓库或 npm 包中。

## 使用

```sh
# 校验，或复制到内容寻址的本地模板库
zzp article-theme --path ./my-template
zzp article-theme --path ./my-template --install ./article-themes

# 仅排版预览，不访问公众号服务器
zzp wechat-export --markdown ./article.md --out ./article.html \
  --article-theme ./my-template --preview-shell-out ./preview.html --no-preview

# 本次文章，独立于 --cover-theme
zzp init --workspace ./workspace --task-kind publish --content-origin user \
  --content-form article --targets wechat --article-theme ./my-template
# 或在已有任务发布时指定
zzp publish --state ./workflow-state.json --article-theme ./my-template
```

账号默认使用 `wx.accounts.<account>.articleTheme`，相对路径以配置文件所在目录为基准。显式 `--article-theme` 优先，路径相对当前目录；handoff 支持同义的可选 `article_theme` 字段。没有选择正文模板时保持既有配置。封面仍使用 `--cover-theme`。

WeChat Visual Studio 的「导出配置」下载独立 `wechat-style.json`，同样通过 `--article-theme` 选择。文件含内嵌 `css`、`editorVars`、`exportTheme`、`syntaxPresets` 和 `structure`；页首图片以内嵌 Data URL 保存。不含账号凭据，不需要附带目录包文件。独立 JSON 使用自身样式，不叠加账号 `theme/customCss`，显式 `wechat-export --custom-css` 仍可覆盖。可用 `article-theme --path` 校验或安装；默认配置引用后由现有 `typeset-assets-sync` 收集部署，详见 [Studio 配置指南](docs/visual-studio-and-config-sync.md)。

目录模板叠加在基础样式上，账号 `theme` 和 `customCss` 仍可覆盖；独立 JSON 使用自身样式。正文模板默认不附带内置账号署名，用户配置的 `footerText` 仍保留。内置渲染器和 myno 的浏览器型插件均由 Pipeline 解析、校验模板；其他 `render()` 型插件需自行支持可选 `articleThemePath`。桌面端预览调用当前已配置的渲染插件。

发布前冻结模板版本、CSS 和资源到工作区 `.zzhub-media/article-themes`；渲染结果记录 `article_theme_hash`。同一篇文章更改模板、版本或声明素材后会重新导出。旧状态不含该字段时仍可使用。

## 包格式

`manifest.json`（schemaVersion=1、engineVersion=1）：

```json
{
  "schemaVersion": 1,
  "engineVersion": 1,
  "id": "my-template",
  "name": "我的正文模板",
  "version": "1.0.0",
  "description": "正文排版",
  "stylesheet": "article.css",
  "sample": "example.md",
  "preview": "preview.html",
  "license": "LICENSE.txt",
  "assets": ["assets/divider.png", "README.md"],
  "editorVars": { "--brand": "#285349" },
  "exportTheme": { "footerText": "" },
  "structure": {
    "numberedHeadings": true,
    "headingLabel": "CHAPTER",
    "quoteLabel": "摘录",
    "headerImage": null
  }
}
```

所列文件必须实际存在。导入拒绝脚本入口、符号链接、目录越界、不兼容版本；每文件最多 5 MiB，总资源最多 20 MiB，CSS 最多 256k 字符。CSS/变量不支持 `url()`、`@import`、CSS 转义或表达式。需要页首素材时使用 `structure.headerImage` 指定包内 PNG/JPEG/GIF/WebP，并在发布时正常上传到用户公众号。

样式继续使用 `.milkdown .editor` 和已有元素节点。可选结构插入真实文本节点，微信公众号不需要 CSS 伪元素或计数器：

- `heading-label`、`heading-number`、`heading-text`：二级标题结构；启用徽章时 `heading-number` 换成 `heading-badge`。
- `quote-label`：引用标签。
- `image-block`、`image-caption`：图片与图注。
- `code-block`、`code-language`、`inline-code`：代码。

对应选择器如 `.milkdown .editor [data-wechat-node="heading-number"]`。最终导出将样式内联，清除临时属性和不支持的布局，正文仍可选择复制。模板应使用微信支持的 block/inline/table 布局，不依赖 flex/grid、脚本、伪元素或联网字体。

## 动效组件

`structure` 可声明五个动效组件，独立 JSON、目录模板和账号 `theme.structure` 通用；不写就没有动效，旧样式的导出结果不变。需要 0.5.0 及以上的 `@akairos/myno`，版本不支持时 `wechat-export --diagnostics` 会提示。

| 字段 | 位置 | 点击反馈 |
| --- | --- | --- |
| `headerBanner` | 全文最前面 | 弹出一句话，几秒后收回 |
| `headingBadge` | H2 编号，需 `numberedHeadings: true` | 晃动、旋转、回弹或弹出 |
| `motionDivider` | 替换正文的 `---` | 加速或亮起，可换一句文字 |
| `quoteMotion` | 引用标签与提示卡标题旁 | 无 |
| `easterEgg` | 相关链接之后、署名之前 | 打开后逐张翻卡，停手自动复位 |

### 套装

`zzp article-theme --presets` 的 `motionPresets` 列出五套现成组合，`--init` 可直接套用：

```bash
zzp article-theme --init ./wechat-style.json --pack slate --motion geek-terminal
```

| ID | 组成 | 示例文章体积 |
| --- | --- | --- |
| `geek-terminal` | 五个组件全开，终端风格 | 约 34 KB |
| `editorial-calm` | 题头、呼吸编号、星芒分割线、引用星芒 | 约 8 KB |
| `playful-egg` | 胶囊编号、波浪圆点、单击彩蛋；无横幅 | 约 18 KB |
| `minimal-pulse` | 细状态栏、圆形编号、流光轨道、脉冲点 | 约 9 KB |
| `off` | 全部关闭 | 0 |

体积按三个 H2、两条分割线的示例文章测得。含横幅的套装以「你的公众号」占位，发布前要改 `headerBanner.brand`，诊断也会提醒。

### 字段

| 组件 | 字段 | 取值（首项为默认） |
| --- | --- | --- |
| `headerBanner` | `variant` | `terminal` / `editorial` / `pulse-card` / `minimal-ticker` |
| | `brand` | 必填，≤ 10 |
| | `subtitle` | ≤ 16 |
| | `slogans` | 2–4 条，各 ≤ 16 |
| | `sloganMotion` | `auto` / `typewriter` / `fade` |
| | `icon` | `terminal` / `spark` / `pulse` / `none` |
| | `clickReveal` | `{ header?: ≤ 16, text: ≤ 18, durationSeconds?: 1.5–6 }`，默认 2.75 秒 |
| `headingBadge` | `shape` | `circle` / `pill` / `square` / `diamond` / `tag` |
| | `motion` | `roll` / `breathe` / `pulse` / `float` / `flip` / `none` |
| | `clickMotion` | `shake` / `spin` / `bounce` / `pop` / `none` |
| | `decoration` | `none` / `equalizer` / `spark` / `pulse-dot` / `scan-bar` / `chevron` |
| `motionDivider` | `variant` | `pulse-rail` / `boost-bar` / `wave-dots` / `scan-line` / `spark-split` |
| | `label`、`boostLabel` | 平时与点击后的文字，各 ≤ 10 |
| `quoteMotion` | `variant` | `pulse-dot` / `scan-bar` / `spark` / `equalizer` / `none` |
| `easterEgg` | `trigger` | `double-click` / `single-click` |
| | `icon` | `egg` / `cat` / `terminal` / `spark` / `gift` / `ticket` / `none` |
| | `transition` | `wipe` / `glitch-slice` / `split-door` / `pixel-rain` / `curtain` / `fade` / `none` |
| | `prompt`、`label` | 待机文案 ≤ 12，右侧署名 ≤ 10 |
| | `cards` | 必填，2–6 张 `{ label?: ≤ 16, text: ≤ 24 }` |
| | `resetSeconds`、`doubleClickSeconds` | 2–15（默认 5）、0.3–1（默认 0.5） |

- 文字上限按单行宽度计：汉字算 1，半角字符算 0.56。超出时校验报错，不会截断。
- 每个组件都支持 `enabled: false` 临时关闭，以及 `accentColor`；除 `quoteMotion` 外还支持 `background` 和 `color`。颜色写 `#RGB` 或 `#RRGGBB`。
- 颜色省略时跟随主题：强调色取 `--brand`，深色底取 `h2Color`，文字色按底色明暗选择。标题本身是品牌色底时，徽章自动反色。
- `clickShake: false` 仍可用，等同 `clickMotion: "none"`。
- 间距可用 `[data-wechat-node="header-banner"]`、`heading-badge`、`motion-divider`、`quote-motion`、`easter-egg` 调整。

Studio 的「动效与交互」面板可以点选套装、逐项微调，并在预览区直接点击试玩。`--diagnostics` 的 `motion` 节给出各组件数量、SVG 总字节和警告；超过 45 KB 时提示占用最多的组件。

组件只用内联 SVG 与 SMIL，不含脚本、`@keyframes` 或 `id`；正文里手写的 SVG 仍会被清理。完整示例见 [examples/article-motion](./examples/article-motion/wechat-style.json)，四套预设的成品在其 [presets](./examples/article-motion/presets) 目录。

## 语法验收

共享验收稿：[all-nodes.md](./src/wechat-preview/fixtures/all-nodes.md)。覆盖 CommonMark、GFM、`==高亮==`、转义、代码里的 `==`、嵌套列表、表格、任务和引用式图片。保留 Crepe 图片比例 `![0.50](image.png "图注")`。原生 HTML 安全转义；不承诺数学公式、Mermaid、脚注、Obsidian 提示块。

导出以浏览器实际解析的图片节点解析相对路径，代码中的 `![示例](path)` 不被改写。Nezus 本地资料库负责已有 Obsidian 图片嵌入转换；纯 CLI 使用标准 Markdown 图片。

`--summary-only` 可省略 stdout 中的 HTML，文件仍写入完整结果，适合桌面桥接处理大图片文章。

## 发布与错误恢复

所有原 CLI 命令、baseUrl、账号 PAT 及 `/api/v1/wx/*` 契约保留。当前实现向草稿写接口提供 `Idempotency-Key`；中转服务需实现该 Header 的去重语义，忽略它的旧服务不具备服务端幂等保证。会员、配额和 PAT 权限由所使用的中转服务管理，Pipeline 不实现这些托管服务策略。

Cloud Worker 当前没有单次任务 `articleTheme` 字段。使用云端默认正文模板时，通过挂载配置中的 `wx.accounts.<account>.articleTheme` 指定，模板路径与资源必须在 Worker 容器内可读取；客户端本地安装模板不会自动同步到服务器。

`WX_RESULT_UNKNOWN` 表示服务可能已经创建草稿。先核对草稿箱；确认需要重试时，执行 `zzp reset --state <路径> --mode publish`，再发布。明确重置会增加尝试编号，生成新幂等身份；普通重复发布仍复用同一身份。存在草稿时优先关联旧 ID 更新，避免新建重复文章。

测试：`bun test src/article-theme.test.ts src/wechat-preview/wechat-export.integration.test.ts src/providers/wechat.test.ts`。导出测试需要本机 Chrome。
