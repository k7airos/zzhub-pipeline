/**
 * text.ts — Deterministic text formatting utilities
 *
 * Replaces the LLM-based zzhub-media-format skill.
 * Rules sourced from: md-style.md + state-contract.md
 *
 * All functions operate on string buffers — they never mutate files directly.
 */

// ── Frontmatter ───────────────────────────────────────────────────

/**
 * Strip YAML frontmatter from markdown content.
 * Only triggers when content starts with "---\n".
 * Returns clean body (content after second "---\n").
 * If no closing "---" found, returns original content (no-op).
 */
export function stripFrontmatter(content: string): string {
  if (!content.startsWith("---\n") && !content.startsWith("---\r\n")) {
    return content;
  }
  // Find the second "---"
  const lineBreak = content.includes("\r\n") ? "\r\n" : "\n";
  const endMarker = `${lineBreak}---${lineBreak}`;
  const endIdx = content.indexOf(endMarker, 4);
  if (endIdx === -1) {
    // Try end-of-file variant: "---" at the end without trailing newline
    const endMarkerEof = `${lineBreak}---`;
    if (content.endsWith(endMarkerEof)) {
      return "";
    }
    return content;
  }
  return content.slice(endIdx + endMarker.length);
}

/**
 * Extract frontmatter as raw string (without delimiters).
 * Returns null if no frontmatter found.
 */
export function extractFrontmatter(content: string): string | null {
  if (!content.startsWith("---\n") && !content.startsWith("---\r\n")) {
    return null;
  }
  const lineBreak = content.includes("\r\n") ? "\r\n" : "\n";
  const startLen = 3 + lineBreak.length; // "---\n"
  const endMarker = `${lineBreak}---${lineBreak}`;
  const endIdx = content.indexOf(endMarker, startLen);
  if (endIdx === -1) {
    const endMarkerEof = `${lineBreak}---`;
    if (content.endsWith(endMarkerEof)) {
      return content.slice(startLen, content.length - endMarkerEof.length);
    }
    return null;
  }
  return content.slice(startLen, endIdx);
}

// ── CJK spacing ───────────────────────────────────────────────────

/**
 * Insert a space between CJK characters and ASCII letters/digits.
 * e.g. "使用OpenClaw管理" -> "使用 OpenClaw 管理"
 */
export function fixCjkSpacing(text: string): string {
  // CJK Unified Ideographs + common CJK ranges
  // 全角区只算全角数字和字母；全角标点（，：！？（）等）自带留白，前后不加空格。
  const cjk =
    /[\u2E80-\u2FFF\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF10-\uFF19\uFF21-\uFF3A\uFF41-\uFF5A]/;

  const chars = [...text];
  const result: string[] = [];

  for (let i = 0; i < chars.length; i++) {
    result.push(chars[i]);

    if (i < chars.length - 1) {
      const curr = chars[i];
      const next = chars[i + 1];
      const currIsCjk = cjk.test(curr);
      const nextIsCjk = cjk.test(next);
      const currIsAsciiWord = /[A-Za-z0-9]/.test(curr);
      const nextIsAsciiWord = /[A-Za-z0-9]/.test(next);

      // CJK followed by ASCII word char, or ASCII word char followed by CJK
      if (
        (currIsCjk && nextIsAsciiWord) ||
        (currIsAsciiWord && nextIsCjk)
      ) {
        result.push(" ");
      }
    }
  }

  return result.join("");
}

// ── Heading normalization ─────────────────────────────────────────

/**
 * Downgrade H1 headings to H2 in article/blog content.
 * Rule: "公众号正文不用一级标题"
 */
export function downgradeH1(text: string): string {
  return text.replace(/^# (?!#)/gm, "## ");
}

/**
 * Remove a leading H1 block from markdown content.
 * Used for channels where the rendered title is provided out-of-band.
 */
export function stripLeadingH1(text: string): string {
  const lineBreak = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  let firstContentIndex = -1;

  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].trim()) {
      firstContentIndex = index;
      break;
    }
  }

  if (firstContentIndex === -1 || !/^# (?!#)/.test(lines[firstContentIndex].trim())) {
    return text;
  }

  let nextIndex = firstContentIndex + 1;
  while (nextIndex < lines.length && !lines[nextIndex].trim()) {
    nextIndex += 1;
  }

  return [...lines.slice(0, firstContentIndex), ...lines.slice(nextIndex)].join(lineBreak);
}

function normalizeHeadingText(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

/**
 * Remove the leading title heading block when it duplicates metadata.title.
 * Accepts either H1 or H2 because prepare formatting may already downgrade H1.
 */
export function stripLeadingTitleHeading(text: string, title: string): string {
  const normalizedTitle = normalizeHeadingText(title);
  if (!normalizedTitle) {
    return text;
  }

  const lineBreak = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  let firstContentIndex = -1;

  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].trim()) {
      firstContentIndex = index;
      break;
    }
  }

  if (firstContentIndex === -1) {
    return text;
  }

  const match = lines[firstContentIndex].trim().match(/^##?\s+(.+)$/);
  if (!match || normalizeHeadingText(match[1]) !== normalizedTitle) {
    return text;
  }

  let nextIndex = firstContentIndex + 1;
  while (nextIndex < lines.length && !lines[nextIndex].trim()) {
    nextIndex += 1;
  }

  return [...lines.slice(0, firstContentIndex), ...lines.slice(nextIndex)].join(lineBreak);
}

/**
 * Remove numeric prefixes from H2 headings.
 * e.g. "## 1. 标题" -> "## 标题", "## 1、标题" -> "## 标题"
 */
export function removeHeadingNumbers(text: string): string {
  return text.replace(
    /^(##\s+)\d+[.、．]\s*/gm,
    "$1",
  );
}

// ── Separator normalization ───────────────────────────────────────

/**
 * Replace horizontal rules (---, ***, ___) with blank lines.
 * Rule: "不用 --- 分割线语法，用空行或段落自然分隔"
 */
export function removeHorizontalRules(text: string): string {
  return text.replace(/^[-*_]{3,}\s*$/gm, "");
}

/**
 * Remove newspic pagination markers such as 【第一页】【第二页】【第N页】
 * and their English equivalents like 【Page 1】.
 * These are editor/orchestrator convenience markers and must not appear in final output.
 */
export function removePageMarkers(text: string): string {
  // Matches Chinese ordinals, digits, and the literal placeholder N used in
  // editor/orchestrator prompts such as 【第N页】. Also supports English
  // fallbacks like 【Page 1】 / 【Page N】.
  return text.replace(
    /【(第(?:[一二三四五六七八九十百\d]+|[Nn])页|Page\s*(?:\d+|[Nn]))】\s*/g,
    "",
  );
}

// ── Blank line compression ────────────────────────────────────────

/**
 * Compress consecutive blank lines to at most `max` blank lines.
 * Default: 2 (matching state-contract.md rule).
 */
export function compressBlankLines(text: string, max = 2): string {
  const threshold = max + 1; // max blank lines = max empty lines between content
  const pattern = new RegExp(`(\\n){${threshold + 1},}`, "g");
  return text.replace(pattern, "\n".repeat(threshold));
}

function splitMarkdownTableRow(line: string): string[] {
  const trimmed = line.trim();
  const normalized = trimmed.replace(/^\|/, "").replace(/\|$/, "");
  return normalized.split("|").map((cell) => cell.trim());
}

function isMarkdownTableSeparator(line: string): boolean {
  const cells = splitMarkdownTableRow(line);
  return (
    cells.length > 0 &&
    cells.every((cell) => /^:?-{3,}:?$/.test(cell))
  );
}

function isMarkdownTableRow(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) {
    return false;
  }
  const cells = splitMarkdownTableRow(trimmed);
  return cells.length >= 2 && cells.some((cell) => cell.length > 0);
}

function convertMarkdownTableBlock(lines: string[]): string[] {
  if (lines.length < 3) {
    return lines;
  }

  const headers = splitMarkdownTableRow(lines[0]);
  const separator = lines[1];
  const rows = lines.slice(2).map(splitMarkdownTableRow);

  if (!isMarkdownTableSeparator(separator) || headers.length < 2) {
    return lines;
  }

  const columnCount = headers.length;
  const normalizedRows = rows
    .map((row) => {
      const cells = [...row];
      while (cells.length < columnCount) cells.push("");
      return cells.slice(0, columnCount);
    })
    .filter((row) => row.some((cell) => cell.trim().length > 0));

  if (normalizedRows.length === 0) {
    return [];
  }

  const blocks: string[] = [];

  for (let col = 1; col < columnCount; col += 1) {
    const sectionTitle = headers[col]?.trim();
    if (!sectionTitle) {
      continue;
    }

    const bulletLines = normalizedRows
      .map((row) => {
        const label = row[0]?.trim();
        const value = row[col]?.trim();

        if (!value || value === "-" || value === "/") {
          return null;
        }
        if (!label) {
          return `- ${value}`;
        }
        return `- ${label}：${value}`;
      })
      .filter((line): line is string => line !== null);

    if (bulletLines.length === 0) {
      continue;
    }

    blocks.push(sectionTitle);
    blocks.push(...bulletLines);
    blocks.push("");
  }

  while (blocks.length > 0 && blocks[blocks.length - 1] === "") {
    blocks.pop();
  }

  return blocks;
}

function convertMarkdownTablesToCompareBlocks(content: string): string {
  const lines = content.split(/\r?\n/);
  const output: string[] = [];
  let index = 0;

  while (index < lines.length) {
    if (
      index + 2 < lines.length &&
      isMarkdownTableRow(lines[index]) &&
      isMarkdownTableSeparator(lines[index + 1])
    ) {
      const block = [lines[index], lines[index + 1]];
      let cursor = index + 2;
      while (cursor < lines.length && isMarkdownTableRow(lines[cursor])) {
        block.push(lines[cursor]);
        cursor += 1;
      }
      output.push(...convertMarkdownTableBlock(block));
      index = cursor;
      continue;
    }

    output.push(lines[index]);
    index += 1;
  }

  return output.join("\n");
}

// ── Illustration markers ──────────────────────────────────────────

/**
 * Remove illustration markers (插图N / 配图N) from text.
 * Rule from state-contract.md: /[插配]图\d+/g
 * Does not modify original file — operates on buffer.
 */
export function removeIllustrationMarkers(text: string): string {
  // Matches standalone 插图1, 配图1, [插图1], [插图 1], etc.
  // Strip the marker and any surrounding whitespace on the same line,
  // so "驻扎，[插图 1] 风" → "驻扎，风" (no stray space left behind)
  //
  // Two-step approach to avoid corrupting markdown image alt text:
  // 1. Bracketed [配图1] — only when NOT preceded by ! (skip ![配图1] inside images)
  // 2. Unbracketed 配图1 — only when NOT preceded by [, !, /, ., or word chars
  let result = text.replace(/(?<!!)[ \t]*\[([插配]图\s*\d+)\][ \t]*/g, "");
  result = result.replace(/(?<![!\[\/.\w])[ \t]*[插配]图\s*\d+[ \t]*/g, "");
  return result;
}

/**
 * Count illustration markers in text.
 * Returns array of matched markers.
 */
export function findIllustrationMarkers(text: string): string[] {
  const matches = text.match(/[插配]图\d+/g);
  return matches ?? [];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Replace illustration markers with markdown image blocks.
 * Used by wechat-article publish after the user has supplied body images.
 */
export function injectIllustrationImages(
  text: string,
  received: Array<{ marker: string; path: string }>,
): string {
  let result = text;

  for (const item of received) {
    if (!item.marker || !item.path) continue;
    const replacement = `\n\n![](<${item.path}>)\n\n`;
    result = result.replace(
      new RegExp(escapeRegExp(item.marker), "g"),
      replacement,
    );
  }

  return compressBlankLines(result);
}

// ── Markdown stripping (for word count) ───────────────────────────

/**
 * Strip Markdown syntax to get plain text (for word/char counting).
 * Removes: headings, bold, italic, links, images, code fences, inline code, blockquotes.
 */
export function stripMarkdown(text: string): string {
  return (
    text
      // Remove code fences
      .replace(/```[\s\S]*?```/g, "")
      // Remove inline code
      .replace(/`[^`]+`/g, "")
      // Remove images
      .replace(/!\[.*?\]\(.*?\)/g, "")
      // Remove links (keep text)
      .replace(/\[([^\]]*)\]\(.*?\)/g, "$1")
      // Remove headings markers
      .replace(/^#{1,6}\s+/gm, "")
      // Remove bold/italic markers
      .replace(/\*{1,3}([^*]+)\*{1,3}/g, "$1")
      // Remove blockquote markers
      .replace(/^>\s?/gm, "")
      // Remove horizontal rules
      .replace(/^[-*_]{3,}\s*$/gm, "")
      .trim()
  );
}

// ── Slug generation ───────────────────────────────────────────────

/**
 * Simple deterministic hash (djb2) for title disambiguation.
 */
function hashString(s: string): number {
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  }
  return h >>> 0;
}

/**
 * Generate a kebab-case slug from a title.
 * Handles CJK by pinyin-free approach: transliterate common chars, keep ASCII.
 * For CJK-heavy titles, uses a simplified approach.
 */
export function generateSlug(title: string): string {
  let slug = title
    .toLowerCase()
    .trim()
    // Replace CJK punctuation with spaces
    .replace(/[，。！？、；：""''【】《》（）…—～·]+/g, " ")
    // Replace ASCII punctuation with spaces
    .replace(/[^a-z0-9\u4e00-\u9fff\s-]/g, " ")
    // For CJK chars: just remove them (slug will be ASCII-only)
    .replace(/[\u4e00-\u9fff]+/g, " ")
    // Collapse whitespace
    .replace(/\s+/g, "-")
    // Remove leading/trailing dashes
    .replace(/^-+|-+$/g, "");

  // If slug is empty (all CJK), fall back to date-based with short hash
  if (!slug) {
    const now = new Date();
    const datePart = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
    const h = hashString(title).toString(16).padStart(6, "0").slice(0, 6);
    slug = `post-${datePart}-${h}`;
  }

  return slug;
}

// ── Date formatting ───────────────────────────────────────────────

/**
 * Get current date as YYYY-MM-DD string.
 */
export function todayDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

// ── Description extraction ────────────────────────────────────────

/**
 * Extract description from body text.
 * Takes first non-empty, non-heading line, strips markdown.
 * For wechat-article: description must not be null.
 */
export function extractDescription(body: string): string {
  const lines = body.split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^#{1,6}\s/.test(trimmed)) continue;
    // Strip inline markdown
    const clean = trimmed
      .replace(/\*{1,3}([^*]+)\*{1,3}/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\[([^\]]*)\]\(.*?\)/g, "$1")
      .trim();
    if (clean) return clean;
  }
  return "";
}

// ── Cover title generation ────────────────────────────────────────

/** 封面保留完整标题，主副标题层级交给渲染器处理。 */
export function generateCoverTitle(title: string): string {
  return title.trim();
}

// ── Highlight words extraction ────────────────────────────────────

/**
 * Extract 1-3 highlight words from a title.
 * Simple algorithm: regex tokenize, prefer shorter words.
 * Rules from publish-rules.md.
 */
export function extractHighlightWords(title: string): string[] {
  // Tokenize: split on spaces, punctuation, CJK boundaries
  const tokens: string[] = [];

  // Extract English words
  const englishWords = title.match(/[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+)*/g);
  if (englishWords) {
    tokens.push(...englishWords);
  }

  if (tokens.length === 0) return [];

  // Deduplicate (case-insensitive)
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const t of tokens) {
    const key = t.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(t);
    }
  }

  // Filter common stopwords
  const stopWords = new Set([
    "the", "and", "for", "with", "from", "this", "that",
    "have", "been", "will", "your", "what", "how", "why",
    "can", "not", "are", "was", "were", "has", "had",
    "its", "his", "her", "our", "their", "you", "all",
    "but", "also", "just", "only", "very", "too", "over",
    "into", "more", "some", "such", "than", "then", "when",
  ]);

  const filtered = unique.filter((w) => !stopWords.has(w.toLowerCase()));

  // Minimum length filter
  const minLengthFiltered = filtered.filter((w) => {
    // Single-character words are never meaningful highlights
    if (w.length < 2) return false;
    // Lowercase-only words must be at least 3 chars (skip prepositions like "to", "in")
    if (w === w.toLowerCase() && w.length < 3) return false;
    return true;
  });

  if (minLengthFiltered.length === 0) return [];

  // Sort: shorter words first (more impactful as highlights)
  minLengthFiltered.sort((a, b) => [...a].length - [...b].length);

  // Take up to 3
  return minLengthFiltered.slice(0, 3);
}

// ── Full format pipeline ──────────────────────────────────────────

/**
 * Apply all formatting rules to article/blog markdown content.
 * This is the deterministic replacement for the format skill.
 *
 * Steps:
 * 1. Fix CJK-ASCII spacing
 * 2. Downgrade H1 to H2
 * 3. Remove heading number prefixes
 * 4. Remove newspic pagination markers (【第N页】)
 * 5. Remove illustration markers ([插图1], [插图 1], 插图1, etc.)
 * 6. Compress consecutive blank lines (max 2)
 */
export function formatArticle(
  body: string,
  options?: { removeHorizontalRules?: boolean },
): string {
  let result = body;
  result = fixCjkSpacing(result);
  result = downgradeH1(result);
  result = removeHeadingNumbers(result);
  if (options?.removeHorizontalRules) {
    result = removeHorizontalRules(result);
  }
  result = removePageMarkers(result);
  result = removeIllustrationMarkers(result);
  result = compressBlankLines(result);
  return result.trim();
}

/**
 * Prepare body text for imgx consumption:
 * 1. Strip frontmatter
 * 2. Remove illustration markers
 * 3. Compress blank lines
 */
export function prepareBodyForImgx(content: string): string {
  let result = stripFrontmatter(content);
  result = removeIllustrationMarkers(result);
  result = compressBlankLines(result);
  return result;
}

/**
 * Prepare body for newspic publish (post-clean.md):
 * 1. Strip frontmatter
 * 2. Strip markdown decorations (but keep structure)
 * 3. Strip newspic pagination markers such as 【第N页】
 */
export function prepareBodyForNewspic(content: string): string {
  let result = stripFrontmatter(content);
  result = convertMarkdownTablesToCompareBlocks(result);
  // Remove code fences first (before inline code regex can eat backticks)
  result = result.replace(/```[\s\S]*?```/g, "");
  // Remove bold/italic markers
  result = result.replace(/\*{1,3}([^*]+)\*{1,3}/g, "$1");
  // Remove inline code (keep text)
  result = result.replace(/`([^`]+)`/g, "$1");
  // Remove images
  result = result.replace(/!\[.*?\]\(.*?\)/g, "");
  // Remove heading markers (keep text)
  result = result.replace(/^#{1,6}\s+/gm, "");
  // Remove blockquote markers (keep text)
  result = result.replace(/^>\s?/gm, "");
  // Remove horizontal rules
  result = result.replace(/^[-*_]{3,}\s*$/gm, "");
  // Remove newspic page markers from final publish content
  result = removePageMarkers(result);
  // Remove illustration markers ([插图1], [插图 1], 插图1, etc.)
  result = removeIllustrationMarkers(result);
  // Strip angle brackets from autolinks (<https://...> → https://...).
  // WeChat newpic treats <...> as HTML and strips it.
  result = result.replace(/<(https?:\/\/[^>]+)>/g, "$1");
  // Compress blank lines
  result = compressBlankLines(result);
  return result.trim() + "\n";
}

// ── Frontmatter builder ───────────────────────────────────────────

/**
 * Build YAML frontmatter string from metadata + route.
 */
export function buildFrontmatter(meta: {
  title: string;
  date: string;
  platform: string;
  description?: string | null;
  tags?: string[];
}): string {
  const lines = ["---"];
  lines.push(`title: "${meta.title.replace(/"/g, '\\"')}"`);
  lines.push(`date: ${meta.date}`);
  lines.push(`platform: ${meta.platform}`);
  if (meta.description) {
    lines.push(`description: "${meta.description.replace(/"/g, '\\"')}"`);
  }
  if (meta.tags && meta.tags.length > 0) {
    lines.push(`tags:`);
    for (const tag of meta.tags) {
      lines.push(`  - ${tag}`);
    }
  }
  lines.push("---");
  return lines.join("\n");
}
