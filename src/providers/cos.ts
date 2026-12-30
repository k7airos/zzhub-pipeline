import { existsSync, readFileSync } from "fs";
import { basename } from "path";
import type { ImageUploadProvider, PipelineConfig } from "../config";
import { reportProgress } from "../monitor/recorder";

const R2_PRESIGN_PATH = "/api/v1/upload/r2";
const STS_PATH = "/api/v1/upload/cos";
const STS_TIMEOUT = 30000;
const UPLOAD_TIMEOUT = 120000;

export const MAX_R2_IMAGE_BYTES = 10 * 1024 * 1024;
export const DEFAULT_R2_PUBLIC_BASE_URL = "https://img.akang.store";

const EXTENSION_CONTENT_TYPES = new Map<string, string>([
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".png", "image/png"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
]);

export interface CosUploadResult {
  localPath: string;
  key: string;
  url: string;
}

export type R2UploadResult = CosUploadResult;

export interface ResolvedImageUploadConfig {
  provider: ImageUploadProvider;
  pat: string;
  baseUrl: string;
  publicBaseUrl: string;
}

export function resolveImageUploadConfig(config: PipelineConfig): ResolvedImageUploadConfig {
  const r2 = config.r2;
  const hasR2 = Boolean(r2 && (r2.pat || r2.baseUrl || r2.publicBaseUrl));
  const provider: ImageUploadProvider = hasR2 ? "r2" : (config.cos.provider ?? "r2");
  const pat = (r2?.pat || config.cos.pat || "").trim();
  const baseUrl = (r2?.baseUrl || config.cos.baseUrl || config.wx.baseUrl || "").trim();
  const publicBaseUrl = (r2?.publicBaseUrl || config.cos.publicBaseUrl || "").trim();
  return { provider, pat, baseUrl, publicBaseUrl };
}

interface R2PresignPayload {
  uploadUrl: string;
  method: string;
  headers: Record<string, string>;
  key: string;
  publicUrl: string;
  expiresIn?: number;
}

interface R2PresignApiResponse {
  code?: number;
  message?: string;
  data?: {
    uploadUrl?: string;
    method?: string;
    headers?: Record<string, string>;
    key?: string;
    publicUrl?: string;
    expiresIn?: number;
  };
}

interface StsPayload {
  TmpSecretId: string;
  TmpSecretKey: string;
  SessionToken: string;
  StartTime: number;
  ExpiredTime: number;
  Bucket: string;
  Region: string;
  Key: string;
}

interface StsApiResponse {
  code?: number;
  message?: string;
  data?: {
    TmpSecretId?: string;
    TmpSecretKey?: string;
    SessionToken?: string;
    StartTime?: number;
    ExpiredTime?: number;
    Bucket?: string;
    Region?: string;
    Key?: string;
  };
}

function redactUploadError(text: string): string {
  return text
    .replace(/Bearer\s+[^\s"',}]+/gi, "Bearer [redacted]")
    .replace(/(X-Amz-(?:Signature|Credential|Security-Token)=)[^&\s"'<>]+/gi, "$1[redacted]")
    .replace(/(["']?(?:TmpSecretKey|TmpSecretId|SessionToken|access_token|token|pat|appSecret|secret)["']?\s*[:=]\s*)["']?[^\s"'&,}]+["']?/gi, "$1[redacted]")
    .slice(0, 300);
}

async function requestJson(
  url: string,
  options: { method: string; headers: Record<string, string>; body?: unknown },
  timeout: number,
  label: string,
): Promise<unknown> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, {
      method: options.method,
      headers: options.headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`${label} request failed: HTTP ${response.status} — ${redactUploadError(text)}`);
    }
    return text ? JSON.parse(text) : {};
  } finally {
    clearTimeout(timeoutId);
  }
}

async function requestR2Presign(
  baseUrl: string,
  pat: string,
  input: { filename: string; sizeBytes: number; contentType: string; folder?: string },
): Promise<R2PresignPayload> {
  const cleanBase = baseUrl.trim().replace(/\/+$/, "");
  if (!cleanBase) {
    throw new Error("No upload baseUrl configured. Set r2.baseUrl, cos.baseUrl, or wx.baseUrl.");
  }
  const cleanFolder = input.folder?.trim().replace(/^\/+|\/+$/g, "") ?? "";
  const response = (await requestJson(
    `${cleanBase}${R2_PRESIGN_PATH}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${pat}`,
      },
      body: {
        filename: input.filename,
        sizeBytes: input.sizeBytes,
        contentType: input.contentType,
        ...(cleanFolder ? { folder: { name: cleanFolder } } : {}),
      },
    },
    STS_TIMEOUT,
    "R2 presign",
  )) as R2PresignApiResponse;

  const d = response?.data;
  const missing = [
    ["uploadUrl", d?.uploadUrl],
    ["key", d?.key],
  ].filter(([, value]) => value === undefined || value === null || value === "");
  if (missing.length > 0) {
    throw new Error(
      `R2 presign response incomplete; missing: ${missing.map(([field]) => field).join(", ")}`,
    );
  }

  return {
    uploadUrl: d!.uploadUrl!,
    method: (d?.method || "PUT").toUpperCase(),
    headers: d?.headers && typeof d.headers === "object" ? d.headers : {},
    key: d!.key!,
    publicUrl: typeof d?.publicUrl === "string" ? d.publicUrl.trim() : "",
    expiresIn: d?.expiresIn,
  };
}

export async function uploadFileToR2(input: {
  localPath: string;
  folder?: string;
  baseUrl: string;
  pat: string;
  publicBaseUrl?: string;
}): Promise<R2UploadResult> {
  const { localPath, folder, baseUrl, pat, publicBaseUrl } = input;

  if (!existsSync(localPath)) {
    throw new Error(`File not found: ${localPath}`);
  }

  const filename = basename(localPath);
  const ext = filename.toLowerCase().match(/\.[^.]+$/)?.[0] ?? "";
  const contentType = EXTENSION_CONTENT_TYPES.get(ext);
  if (!contentType) {
    throw new Error(
      `Unsupported image type: ${filename}. Supported: ${[...EXTENSION_CONTENT_TYPES.keys()].join(", ")}`,
    );
  }

  const buffer = readFileSync(localPath);
  if (buffer.byteLength === 0) {
    throw new Error(`Image file is empty: ${filename}`);
  }
  if (buffer.byteLength > MAX_R2_IMAGE_BYTES) {
    throw new Error(
      `Image exceeds R2 10 MB limit: ${filename} (${buffer.byteLength} bytes > ${MAX_R2_IMAGE_BYTES} bytes)`,
    );
  }

  const presign = await requestR2Presign(baseUrl, pat, {
    filename,
    sizeBytes: buffer.byteLength,
    contentType,
    folder,
  });

  reportProgress({
    stage: "upload.r2",
    message: "正在上传 R2 图片",
    current: 0,
    total: buffer.byteLength,
    unit: "bytes",
  });

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), UPLOAD_TIMEOUT);
  try {
    const putHeaders: Record<string, string> = {
      "Content-Type": contentType,
      "Content-Length": String(buffer.byteLength),
      ...presign.headers,
    };
    const response = await fetch(presign.uploadUrl, {
      method: presign.method || "PUT",
      headers: putHeaders,
      body: buffer,
      signal: controller.signal,
    });
    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      throw new Error(
        `R2 upload failed: HTTP ${response.status}${errorText ? ` — ${redactUploadError(errorText)}` : ""}`,
      );
    }
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(`R2 upload timed out: ${filename}`);
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }

  reportProgress({
    stage: "upload.r2",
    current: buffer.byteLength,
    total: buffer.byteLength,
    unit: "bytes",
  });

  const fallbackBase = (publicBaseUrl || "").trim().replace(/\/+$/, "");
  const url = presign.publicUrl || (fallbackBase ? `${fallbackBase}/${presign.key}` : "");
  if (!url) {
    throw new Error("R2 upload succeeded but response omitted publicUrl and no publicBaseUrl is configured.");
  }

  return {
    localPath,
    key: presign.key,
    url,
  };
}

async function requestSts(
  baseUrl: string,
  pat: string,
  filename: string,
  folder: string,
): Promise<StsPayload> {
  const response = (await requestJson(
    `${baseUrl.replace(/\/$/, "")}${STS_PATH}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${pat}`,
      },
      body: { filename, folder: { name: folder } },
    },
    STS_TIMEOUT,
    "COS STS",
  )) as StsApiResponse;

  const d = response?.data;
  const missing = [
    ["TmpSecretId", d?.TmpSecretId],
    ["TmpSecretKey", d?.TmpSecretKey],
    ["SessionToken", d?.SessionToken],
    ["Bucket", d?.Bucket],
    ["Region", d?.Region],
    ["Key", d?.Key],
    ["StartTime", d?.StartTime],
    ["ExpiredTime", d?.ExpiredTime],
  ].filter(([, value]) => value === undefined || value === null || value === "");
  if (missing.length > 0) {
    throw new Error(
      `COS STS response incomplete; missing: ${missing.map(([field]) => field).join(", ")}`,
    );
  }
  const data = d as Required<NonNullable<StsApiResponse["data"]>>;

  return {
    TmpSecretId: data.TmpSecretId,
    TmpSecretKey: data.TmpSecretKey,
    SessionToken: data.SessionToken,
    StartTime: data.StartTime,
    ExpiredTime: data.ExpiredTime,
    Bucket: data.Bucket,
    Region: data.Region,
    Key: data.Key,
  };
}

async function uploadFileToLegacyCos(input: {
  localPath: string;
  folder: string;
  baseUrl: string;
  cosPat: string;
  publicBaseUrl: string;
}): Promise<CosUploadResult> {
  const { localPath, folder, baseUrl, cosPat, publicBaseUrl } = input;

  if (!existsSync(localPath)) {
    throw new Error(`File not found: ${localPath}`);
  }

  const filename = basename(localPath);
  const ext = filename.toLowerCase().match(/\.[^.]+$/)?.[0] ?? "";
  const contentType = EXTENSION_CONTENT_TYPES.get(ext);
  if (!contentType) {
    throw new Error(
      `Unsupported image type: ${filename}. Supported: ${[...EXTENSION_CONTENT_TYPES.keys()].join(", ")}`,
    );
  }

  const sts = await requestSts(baseUrl, cosPat, filename, folder);
  reportProgress({ stage: "upload.cos", message: "正在上传 COS 文件" });
  const buffer = readFileSync(localPath);

  const { default: COS } = await import("cos-nodejs-sdk-v5");
  const cos = new COS({
    SecretId: sts.TmpSecretId,
    SecretKey: sts.TmpSecretKey,
    SecurityToken: sts.SessionToken,
  });

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const timeoutId = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`COS upload timed out: ${filename}`));
    }, UPLOAD_TIMEOUT);

    cos.putObject(
      {
        Bucket: sts.Bucket,
        Region: sts.Region,
        Key: sts.Key,
        Body: buffer,
        ContentType: contentType,
        onProgress: ({ loaded, total }) => reportProgress({ stage: "upload.cos", current: loaded, total, unit: "bytes" }),
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        if (err) {
          reject(new Error(`COS upload failed: ${err.message ?? JSON.stringify(err)}`));
        } else {
          resolve();
        }
      },
    );
  });

  return {
    localPath,
    key: sts.Key,
    url: `${publicBaseUrl.replace(/\/+$/, "")}/${sts.Key}`,
  };
}

export async function uploadFileToCos(input: {
  localPath: string;
  folder: string;
  baseUrl: string;
  cosPat: string;
  publicBaseUrl: string;
  provider?: ImageUploadProvider;
}): Promise<CosUploadResult> {
  if (input.provider === "cos") {
    return uploadFileToLegacyCos(input);
  }
  return uploadFileToR2({
    localPath: input.localPath,
    folder: input.folder,
    baseUrl: input.baseUrl,
    pat: input.cosPat,
    publicBaseUrl: input.publicBaseUrl,
  });
}
