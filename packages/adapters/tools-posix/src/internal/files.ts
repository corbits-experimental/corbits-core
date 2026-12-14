import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { errorCode } from "@corbits-experimental/core-adapter-kit";

// Resolves a model-supplied path inside the workdir, or throws.
export type Resolve = (raw: string) => Promise<string>;

// Node's fs errors name the absolute path; the model only knows the one it
// passed, so the common codes are restated in its terms.
function explain(error: unknown, raw: string): Error {
  const code = errorCode(error);
  if (code === "ENOENT") return new Error(`file not found: ${raw}`);
  if (code === "EACCES") return new Error(`permission denied: ${raw}`);
  if (code === "EISDIR") return new Error(`path is a directory: ${raw}`);
  if (code === "ENOTDIR") return new Error(`not a directory: ${raw}`);
  return error instanceof Error ? error : new Error(String(error));
}

async function readText(
  path: string,
  raw: string,
  signal: AbortSignal,
): Promise<string> {
  let bytes: Buffer;
  try {
    bytes = await readFile(path, { signal });
  } catch (error) {
    throw explain(error, raw);
  }
  if (bytes.includes(0)) throw new Error(`refusing binary file: ${raw}`);
  return bytes.toString("utf8");
}

async function writeText(
  path: string,
  raw: string,
  content: string,
  signal: AbortSignal,
): Promise<void> {
  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, { encoding: "utf8", signal });
  } catch (error) {
    throw explain(error, raw);
  }
}

export async function readFileTool(
  args: { path: string; offset?: number; limit?: number },
  resolvePath: Resolve,
  signal: AbortSignal,
): Promise<string> {
  const { path: raw, offset = 0 } = args;
  const text = await readText(await resolvePath(raw), raw, signal);
  const lines = text.split("\n");
  const limit = args.limit ?? lines.length;
  return lines
    .slice(offset, offset + limit)
    .map((line, i) => `${String(offset + i + 1).padStart(6, " ")}\t${line}`)
    .join("\n");
}

export async function writeFileTool(
  args: { path: string; content: string },
  resolvePath: Resolve,
  signal: AbortSignal,
): Promise<string> {
  const { path: raw, content } = args;
  await writeText(await resolvePath(raw), raw, content, signal);
  return `wrote ${String(Buffer.byteLength(content))} bytes to ${raw}`;
}

export async function editFileTool(
  args: {
    path: string;
    old_string: string;
    new_string: string;
    replace_all?: boolean;
  },
  resolvePath: Resolve,
  signal: AbortSignal,
): Promise<string> {
  const {
    path: raw,
    old_string: oldString,
    new_string: newString,
    replace_all: replaceAll = false,
  } = args;
  if (oldString === "") throw new Error("old_string must not be empty");
  const path = await resolvePath(raw);
  const parts = (await readText(path, raw, signal)).split(oldString);
  const count = parts.length - 1;
  if (count === 0) throw new Error(`old_string not found in ${raw}`);
  if (count > 1 && !replaceAll) {
    throw new Error(
      `old_string is not unique (${String(count)} occurrences) in ${raw}; set replace_all to replace every one`,
    );
  }
  // split/join rather than String.replace, whose replacement string expands
  // `$&` and friends and would corrupt code that contains them.
  await writeText(path, raw, parts.join(newString), signal);
  return `replaced ${String(count)} occurrence(s) in ${raw}`;
}

export async function listDirectoryTool(
  args: { path?: string },
  resolvePath: Resolve,
): Promise<string> {
  const raw = args.path ?? ".";
  let entries;
  try {
    entries = await readdir(await resolvePath(raw), { withFileTypes: true });
  } catch (error) {
    throw explain(error, raw);
  }
  const names = entries
    .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
    .toSorted();
  return names.length === 0 ? `${raw} is empty` : names.join("\n");
}
