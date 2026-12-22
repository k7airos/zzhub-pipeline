import { readFile } from "fs/promises";
import { dirname, resolve } from "path";

import { parseArgs, requireArg } from "../args";
import { printResult, renderTaskShape } from "../output";
import {
  normalizeNewspicRenderSpec,
  readResolvedState,
  reenterRender,
  writeState,
} from "../state";
import { resolveNewspicSpecPaths, validateNewspicExternalImages } from "../newspic-sequence";
import { getTaskByStatePath } from "../task-manager";
import { reconcileStateArtifacts } from "../workflow-materials";

export async function attachNewspicSpec(args: string[]): Promise<void> {
  const parsed = parseArgs(args);

  if (parsed.help) {
    console.log(`
Usage: zzhub-pipeline attach-newspic-spec [options]

Options:
  --state  Path to state JSON (required)
  --file   Path to newspic render spec JSON (required)

Spec fields for finished images (optional, PNG inside the task workspace;
relative paths resolve against the spec file):
  cover_image   Finished 3:4 cover that replaces the rendered cover
  image_pages   [{ "after_page": 0, "path": "x.png" }] image-only pages placed
                after rendered text page N (0 = right after the cover)
`.trim());
    return;
  }

  const requestedStatePath = requireArg(parsed, "state", "state JSON path");
  const specPath = requireArg(parsed, "file", "newspic render spec file");

  const resolved = await readResolvedState(requestedStatePath);
  const statePath = resolved.path;
  const state = resolved.state;
  const prepareWasDone = state.phase.prepare.status === "done";
  const spec = JSON.parse(await readFile(specPath, "utf-8")) as unknown;
  // 外部封面 / 插图页的相对路径按 spec 文件目录解析，并提前校验在工作区内。
  const newspicRender = resolveNewspicSpecPaths(normalizeNewspicRenderSpec(spec), dirname(resolve(specPath)));
  await validateNewspicExternalImages(newspicRender, state.workspace_root);
  state.intent.newspic_render = newspicRender;
  await reconcileStateArtifacts(state);
  if (prepareWasDone) {
    reenterRender(state);
  }
  await writeState(statePath, state);

  const task = await getTaskByStatePath(statePath);
  printResult(
    {
      summary: task.summary,
      blockers: task.blockers,
      next_action: task.next_action,
    },
    renderTaskShape,
  );
}
