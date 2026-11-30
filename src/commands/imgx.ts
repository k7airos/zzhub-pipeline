import {
  runRenderArticleCli,
  runRenderCardCli,
} from "../imgx";
import { ensureFonts } from "../runtime-paths";

type ImgxHandler = (args: string[]) => unknown;

const IMGX_COMMANDS: Record<string, ImgxHandler> = {
  "render-article": runRenderArticleCli,
  "render-card": runRenderCardCli,
};

export async function imgxCommand(args: string[]): Promise<void> {
  const subcommand = args[0];

  if (!subcommand || subcommand === "--help" || subcommand === "-h") {
    printUsage();
    return;
  }

  const handler = IMGX_COMMANDS[subcommand];
  if (!handler) {
    throw new Error(`Unknown imgx subcommand: ${subcommand}`);
  }

  if (subcommand !== "render-card" && subcommand !== "render-article") await ensureFonts();
  try {
    await handler(args.slice(1));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("@napi-rs/canvas") || msg.includes("Cannot find package")) {
      throw new Error(
        "@napi-rs/canvas not installed. Required for image rendering.\n" +
        "Install it with:\n" +
        "  npm install @napi-rs/canvas\n" +
        "  # or: bun add @napi-rs/canvas",
      );
    }
    throw err;
  }
}

function printUsage(): void {
  console.log(
    [
      "Usage: zzhub-pipeline imgx <subcommand> [options]",
      "",
      "Subcommands:",
      "  render-card     Render poster-3-4 / wechat-cover-split / tips-3-4",
      "  render-article  Render longform-3-4 article pages",
    ].join("\n"),
  );
}
