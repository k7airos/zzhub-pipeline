import { optionalArg, parseArgs, requireArg } from "../args";
import { loadConfig, type ImageUploadProvider } from "../config";
import { printHelp, printResult } from "../output";
import { resolveImageUploadConfig, uploadFileToCos, type CosUploadResult } from "../providers/cos";

type CosUploader = (input: {
  localPath: string;
  folder: string;
  baseUrl: string;
  cosPat: string;
  publicBaseUrl: string;
  provider?: ImageUploadProvider;
}) => Promise<CosUploadResult>;

export function createCosUploadCommand(uploader: CosUploader = uploadFileToCos) {
  return async function cosUploadCommand(args: string[]): Promise<void> {
    const parsed = parseArgs(args);

    if (parsed.help) {
      printHelp(`
Usage: zzhub-pipeline r2-upload --file <path> [options]
       zzhub-pipeline cos-upload --file <path> [options]

Options:
  --file             Local image file path
  --folder           Upload folder name, e.g. notes/note-id
  --alt              Markdown image alt text
  --provider         Upload provider: r2 (default) or cos
  --base-url         Hub base URL for upload API, defaults to r2/cos/wx.baseUrl
  --pat              Upload PAT, defaults to r2.pat or cos.pat
  --public-base-url  Public CDN base URL (fallback when server omits publicUrl)
`.trim());
      return;
    }

    const config = loadConfig();
    const uploadConfig = resolveImageUploadConfig(config);
    const localPath = requireArg(parsed, "file", "local image file path");
    const folder = optionalArg(parsed, "folder") || "uploads";
    const baseUrl = optionalArg(parsed, "base-url") || uploadConfig.baseUrl;
    const cosPat = optionalArg(parsed, "pat") || uploadConfig.pat;
    const publicBaseUrl = optionalArg(parsed, "public-base-url") || uploadConfig.publicBaseUrl;
    const rawProvider = optionalArg(parsed, "provider");
    if (rawProvider && rawProvider !== "r2" && rawProvider !== "cos") {
      throw new Error(`Invalid --provider: ${rawProvider}. Expected r2 or cos.`);
    }
    const explicitProvider: ImageUploadProvider | undefined =
      (rawProvider as ImageUploadProvider | undefined) ??
      (uploadConfig.provider === "cos" ? "cos" : undefined);
    const alt = optionalArg(parsed, "alt") || "";

    if (!cosPat) {
      throw new Error("No upload PAT configured. Set r2.pat or cos.pat in config or pass --pat.");
    }

    const result = await uploader({
      localPath,
      folder,
      baseUrl,
      cosPat,
      publicBaseUrl,
      ...(explicitProvider ? { provider: explicitProvider } : {}),
    });

    printResult({
      local_path: result.localPath,
      key: result.key,
      url: result.url,
      markdown: `![${alt}](${result.url})`,
    });
  };
}

export const cosUpload = createCosUploadCommand();
