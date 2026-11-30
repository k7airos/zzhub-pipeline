import { existsSync, readFileSync } from "fs";
import { basename } from "path";
import COS from "cos-nodejs-sdk-v5";
import { reportProgress } from "../monitor/recorder";

const STS_PATH = "/api/v1/upload/cos";
const STS_TIMEOUT = 30000;
const UPLOAD_TIMEOUT = 120000;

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

function redactCosError(text: string): string {
  return text
    .replace(/Bearer\s+[^\s"',}]+/gi, "Bearer [redacted]")
    .replace(/(["']?(?:TmpSecretKey|TmpSecretId|SessionToken|access_token|token|pat|appSecret|secret)["']?\s*[:=]\s*)["']?[^\s"'&,}]+["']?/gi, "$1[redacted]")
    .slice(0, 300);
}

async function requestJson(
  url: string,
  options: { method: string; headers: Record<string, string>; body?: unknown },
  timeout: number,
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
      throw new Error(`COS STS request failed: HTTP ${response.status} — ${redactCosError(text)}`);
    }
    return text ? JSON.parse(text) : {};
  } finally {
    clearTimeout(timeoutId);
  }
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

export async function uploadFileToCos(input: {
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
    url: `${publicBaseUrl}/${sts.Key}`,
  };
}
