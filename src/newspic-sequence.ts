/**
 * 贴图外部成品图：用外部封面替换渲染封面，并把纯图片页插到 Typeset 文字页之间。
 *
 * 外部图片只在 render 时读取一次并复制进 images/newspic/，之后 publish 只读这里的产物，
 * 页序直接体现在 article-NN.png 的编号里，publish 与磁盘自愈逻辑都无需改动。
 */

import { mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { imageSize } from "image-size";

import type { NewspicRenderSpec, RenderAsset } from "./state";

/** 微信贴图最多 20 张图（含封面）。 */
export const NEWSPIC_MAX_PHOTOS = 20;
/** 外部成品图大小上限，按微信永久图片素材 10MB 计。 */
export const NEWSPIC_EXTERNAL_IMAGE_MAX_BYTES = 10 * 1024 * 1024;

type ExternalImageRole = "cover" | "page";

/** 最终内页顺序里的一项：Typeset 文字页或外部图片页。 */
export type NewspicSequenceEntry =
  | { source: "text"; page: number }
  | { source: "image"; index: number };

/** spec 是否用到外部封面或插图页。 */
export function hasNewspicExternalImages(spec: Pick<NewspicRenderSpec, "cover_image" | "image_pages">): boolean {
  return Boolean(spec.cover_image) || (spec.image_pages?.length ?? 0) > 0;
}

/** 相对路径按 spec 文件所在目录解析成绝对路径；只改路径，不读文件。 */
export function resolveNewspicSpecPaths(spec: NewspicRenderSpec, baseDir: string): NewspicRenderSpec {
  if (!hasNewspicExternalImages(spec)) return spec;
  const absolute = (path: string) => (isAbsolute(path) ? path : resolve(baseDir, path));
  return {
    ...spec,
    cover_image: spec.cover_image ? absolute(spec.cover_image) : undefined,
    image_pages: (spec.image_pages ?? []).map((item) => ({ ...item, path: absolute(item.path) })),
  };
}

/** 读取一张外部成品图：必须在工作区内（含软链接解析）、PNG、≤10MB，封面还须是 3:4。 */
export async function readNewspicExternalImage(
  path: string,
  workspaceRoot: string,
  role: ExternalImageRole,
): Promise<Buffer> {
  const label = role === "cover" ? "贴图外部封面" : "贴图插图页";
  if (!isAbsolute(path)) throw new Error(`${label}必须是绝对路径：${path}`);
  if (!workspaceRoot) throw new Error(`${label}需要任务工作区才能校验路径`);
  const realRoot = await realpath(workspaceRoot);
  const realFile = await realpath(path).catch(() => {
    throw new Error(`${label}不存在：${path}`);
  });
  const rel = relative(realRoot, realFile);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`${label}不在任务工作区内：${path}（工作区 ${workspaceRoot}）`);
  }
  const info = await stat(realFile);
  if (!info.isFile()) throw new Error(`${label}不是文件：${path}`);
  if (info.size > NEWSPIC_EXTERNAL_IMAGE_MAX_BYTES) throw new Error(`${label}超过 10MB：${path}`);
  const bytes = await readFile(realFile);
  if (bytes.byteLength > NEWSPIC_EXTERNAL_IMAGE_MAX_BYTES) throw new Error(`${label}超过 10MB：${path}`);
  let size: ReturnType<typeof imageSize>;
  try {
    size = imageSize(bytes);
  } catch {
    throw new Error(`${label}不是有效图片：${path}`);
  }
  if (size.type !== "png" || !size.width || !size.height) throw new Error(`${label}只支持 PNG：${path}`);
  // 封面按 3:4 校验，允许 1% 误差，避免信息流里裁切出意外画面。
  if (role === "cover" && Math.abs(size.width * 4 - size.height * 3) > size.height * 3 * 0.01) {
    throw new Error(`${label}必须是 3:4（如 1080×1440），当前 ${size.width}×${size.height}：${path}`);
  }
  return bytes;
}

/** 提前校验 spec 里所有外部图片，给 init / attach-newspic-spec 尽早报错。 */
export async function validateNewspicExternalImages(spec: NewspicRenderSpec, workspaceRoot: string): Promise<void> {
  if (spec.cover_image) await readNewspicExternalImage(spec.cover_image, workspaceRoot, "cover");
  for (const item of spec.image_pages ?? []) await readNewspicExternalImage(item.path, workspaceRoot, "page");
}

/** 按 after_page 把图片页插到文字页之间；after_page=0 紧跟封面，同一位置保持数组顺序。 */
export function planNewspicSequence(
  textPageCount: number,
  imagePages: Array<{ after_page: number }>,
): NewspicSequenceEntry[] {
  imagePages.forEach((item, index) => {
    if (item.after_page > textPageCount) {
      throw new Error(`第 ${index + 1} 张插图页 after_page=${item.after_page}，但只渲染出 ${textPageCount} 张文字页`);
    }
  });
  const sequence: NewspicSequenceEntry[] = [];
  const insertAfter = (page: number) =>
    imagePages.forEach((item, index) => {
      if (item.after_page === page) sequence.push({ source: "image", index });
    });
  insertAfter(0);
  for (let page = 1; page <= textPageCount; page += 1) {
    sequence.push({ source: "text", page });
    insertAfter(page);
  }
  return sequence;
}

/** 先写临时文件再改名，避免中途失败留下半张图。 */
async function writeAtomic(path: string, bytes: Uint8Array): Promise<void> {
  const temporary = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temporary, bytes, { mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

/**
 * 用外部封面与插图页重排贴图产物：重写 cover.png 与 article-NN.png，清掉多余旧页，
 * 返回按最终顺序排列的产物清单。spec 没有外部图片时原样返回。
 */
export async function composeNewspicAssets(input: {
  spec: NewspicRenderSpec;
  workspaceRoot: string;
  outputDir: string;
  assets: RenderAsset[];
}): Promise<RenderAsset[]> {
  const { spec, workspaceRoot, outputDir, assets } = input;
  if (!hasNewspicExternalImages(spec)) return assets;

  const route = "wechat-newspic" as const;
  const renderedCover = assets.find((asset) => asset.kind === "cover");
  const textPages = assets
    .filter((asset) => asset.kind === "page")
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const imagePages = spec.image_pages ?? [];
  const sequence = planNewspicSequence(textPages.length, imagePages);

  const photoCount = (spec.cover_image || renderedCover ? 1 : 0) + sequence.length;
  if (photoCount > NEWSPIC_MAX_PHOTOS) {
    throw new Error(`贴图共 ${photoCount} 张（含封面），超过微信上限 ${NEWSPIC_MAX_PHOTOS} 张`);
  }
  if (spec.max_pages > 0 && sequence.length > spec.max_pages) {
    throw new Error(`贴图内页共 ${sequence.length} 张（含插图页），超过 max_pages=${spec.max_pages}`);
  }

  // 全部读进内存并校验通过后再改磁盘，任何一张不合格都不动已有产物。
  const coverBytes = spec.cover_image
    ? await readNewspicExternalImage(spec.cover_image, workspaceRoot, "cover")
    : null;
  const imageBytes: Buffer[] = [];
  for (const item of imagePages) imageBytes.push(await readNewspicExternalImage(item.path, workspaceRoot, "page"));
  const textBytes = await Promise.all(textPages.map((asset) => readFile(asset.path)));

  await mkdir(outputDir, { recursive: true });
  const composed: RenderAsset[] = [];
  if (coverBytes) {
    const coverPath = join(outputDir, "cover.png");
    await writeAtomic(coverPath, coverBytes);
    composed.push({ kind: "cover", route, path: coverPath });
  } else if (renderedCover) {
    composed.push(renderedCover);
  }
  for (const [position, entry] of sequence.entries()) {
    const index = position + 1;
    const path = join(outputDir, `article-${String(index).padStart(2, "0")}.png`);
    await writeAtomic(path, entry.source === "text" ? textBytes[entry.page - 1] : imageBytes[entry.index]);
    composed.push({ kind: "page", route, path, index });
  }

  // 清掉编号超出新页数的旧内页，防止磁盘自愈时把旧图当成产物。
  for (const name of await readdir(outputDir)) {
    const match = name.match(/^article-(\d+)\.png$/);
    if (match && Number.parseInt(match[1], 10) > sequence.length) await rm(join(outputDir, name), { force: true });
  }
  return composed;
}
