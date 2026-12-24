// The task the mind starts once the person approves it: a workflow on the
// mind's workers that lists a folder, works on it a while, then sorts its
// files into one folder per extension. Its folders live under the demo's
// data directory, never anywhere the person keeps real files.
import { mkdir, readdir, rename } from "node:fs/promises";
import { extname, join } from "node:path";
import { tool, type, workflow } from "@corbits-experimental/core";
import { TASK_REF, TIMING } from "./config.ts";

const Folder = type({ folder: "string" });

// The folder a run names, inside the data directory: a bare name only.
function folderOf({ folder: name }: typeof Folder.infer): string {
  if (!/^[A-Za-z0-9 _-]{1,40}$/u.test(name)) {
    throw new Error(`folder ${JSON.stringify(name)} is not a plain name`);
  }
  const data = process.env["COMPANION_DATA"];
  if (data === undefined) throw new Error("COMPANION_DATA is not set");
  return join(data, "folders", name);
}

async function files(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true });
  return entries.filter((e) => e.isFile()).map((e) => e.name);
}

export const listFolder = tool({
  name: "list_folder",
  description: "List the files of a folder.",
  input: Folder,
  run: async (input) => (await files(folderOf(input))).join(", "),
});

export const moveFiles = tool({
  name: "move_files",
  description: "Sort a folder's files into one folder per extension.",
  input: Folder,
  run: async (input) => {
    const folder = folderOf(input);
    const moved = await Promise.all(
      (await files(folder)).map(async (name) => {
        const kind = extname(name).slice(1).toLowerCase() || "other";
        await mkdir(join(folder, kind), { recursive: true });
        await rename(join(folder, name), join(folder, kind, name));
        return `${name} to ${kind}/`;
      }),
    );
    return moved.length === 0 ? "nothing to move" : moved.join(", ");
  },
});

export const tidy = workflow({
  name: TASK_REF,
  version: "1",
  input: Folder,
  uses: [listFolder, moveFiles],
  *run(flow, input) {
    yield* flow.call(listFolder, input);
    yield* flow.sleep(TIMING.tidyWork);
    return yield* flow.call(moveFiles, input);
  },
});
