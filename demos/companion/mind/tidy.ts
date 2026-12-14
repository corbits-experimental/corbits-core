// The task the mind starts once the person approves it: a workflow on the
// mind's workers that lists a folder, works on it a while, then sorts its
// files into one folder per extension. Its folders live under the demo's
// data directory, never anywhere the person keeps real files.
import { mkdir, readdir, rename } from "node:fs/promises";
import { extname, join } from "node:path";
import { defineTool } from "@corbits-experimental/core-adapter-kit";
import type { Director } from "@corbits-experimental/core-protocol";
import { defineWorkflow, from, tool, wait } from "@corbits-experimental/core";
import { TASK_REF, TIMING } from "./config.ts";

const FOLDER_SCHEMA = {
  type: "object",
  properties: { folder: { type: "string" } },
  required: ["folder"],
} as const;

// The folder a run names, inside the data directory: a bare name only.
function folderOf(args: Record<string, unknown>): string {
  const name = String(args["folder"] ?? "");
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

export const listFolder = defineTool({
  name: "list_folder",
  description: "List the files of a folder.",
  inputSchema: FOLDER_SCHEMA,
  handler: async (args) => (await files(folderOf(args))).join(", "),
});

export const moveFiles = defineTool({
  name: "move_files",
  description: "Sort a folder's files into one folder per extension.",
  inputSchema: FOLDER_SCHEMA,
  handler: async (args) => {
    const folder = folderOf(args);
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

export const tidy: Director = defineWorkflow({
  id: TASK_REF,
  tools: [listFolder, moveFiles],
  steps: {
    look: tool("list_folder", { input: from("input") }),
    work: wait({ forMs: TIMING.tidyWorkMs, after: ["look"] }),
    move: tool("move_files", { input: from("input"), after: ["work"] }),
  },
  output: from("steps.move.output"),
});
