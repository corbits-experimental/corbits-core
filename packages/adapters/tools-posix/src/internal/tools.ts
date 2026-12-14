import { sep } from "node:path";
import {
  defineTool,
  resolveInside,
  type Tool,
} from "@corbits-experimental/core-adapter-kit";
import { type } from "arktype";
import {
  editFileTool,
  listDirectoryTool,
  readFileTool,
  writeFileTool,
  type Resolve,
} from "./files.ts";
import { GIT_COMMANDS, gitArgv, gitEnv } from "./git.ts";
import { relativeTo } from "./paths.ts";
import { formatOutcome, runProcess } from "./process.ts";

export interface ToolConfig {
  realRoot: string;
  shell: string;
  env: Record<string, string | undefined>;
  timeoutMs: number;
  maxOutputBytes: number;
}

// Each description reads after "must be", in the error a model gets for an
// argument that does not fit, as well as in the schema it is offered.
const where = type.string.describe("a path relative to the working directory");
const count = (what: string) =>
  type("number >= 0").describe(`${what} of 0 or more`);

function resolvers(config: ToolConfig): { read: Resolve; write: Resolve } {
  const read: Resolve = (raw) => resolveInside(config.realRoot, raw);
  // Writing into .git would let a model rewrite hooks or config and step
  // around the git subset, so file writes may not reach it.
  const write: Resolve = async (raw) => {
    const path = await read(raw);
    if (relativeTo(config.realRoot, path).split(sep).includes(".git")) {
      throw new Error(`refusing to write inside .git: ${raw}`);
    }
    return path;
  };
  return { read, write };
}

function fileTools(read: Resolve, write: Resolve): Tool[] {
  return [
    defineTool({
      name: "read_file",
      description:
        "Read a text file in the working directory and return it with 1-based line numbers.",
      input: type({
        path: where,
        "offset?": type("number >= 0").describe("a first line, counted from 0"),
        "limit?": count("a number of lines"),
      }),
      handler: (args, { signal }) => readFileTool(args, read, signal),
    }),
    defineTool({
      name: "write_file",
      description:
        "Write a whole file in the working directory, creating parent directories as needed.",
      input: type({
        path: where,
        content: type.string.describe("the full new content"),
      }),
      handler: (args, { signal }) => writeFileTool(args, write, signal),
    }),
    defineTool({
      name: "edit_file",
      description:
        "Replace an exact string in a file. old_string must occur exactly once unless replace_all is true.",
      input: type({
        path: where,
        old_string: type.string.describe("the exact text to find"),
        new_string: type.string.describe("the replacement text"),
        "replace_all?": type.boolean.describe(
          "whether to replace every occurrence instead of requiring one",
        ),
      }),
      handler: (args, { signal }) => editFileTool(args, write, signal),
    }),
    defineTool({
      name: "list_directory",
      description:
        "List a directory in the working directory; subdirectories end with '/'.",
      input: type({ "path?": where }),
      handler: (args) => listDirectoryTool(args, read),
    }),
  ];
}

type Run = (
  argv: string[],
  env: Record<string, string | undefined>,
  timeoutMs: number,
  signal: AbortSignal,
) => Promise<string>;

const runner =
  (config: ToolConfig): Run =>
  async (argv, env, timeoutMs, signal) =>
    formatOutcome(
      await runProcess(argv, {
        cwd: config.realRoot,
        env,
        timeoutMs,
        maxOutputBytes: config.maxOutputBytes,
        signal,
      }),
    );

function processTools(config: ToolConfig, read: Resolve): Tool[] {
  const run = runner(config);
  return [
    defineTool({
      name: "shell",
      description:
        "Run a shell command in the working directory. Returns combined stdout and stderr, prefixed with the exit code when it is not zero.",
      input: type({
        command: type.string.describe("a command line"),
        "timeout_ms?": count(
          "a timeout in milliseconds, capped at the configured limit,",
        ),
      }),
      handler: ({ command, timeout_ms }, { signal }) =>
        run(
          [config.shell, "-c", command],
          config.env,
          Math.min(timeout_ms ?? config.timeoutMs, config.timeoutMs),
          signal,
        ),
    }),
    defineTool({
      name: "git",
      description:
        "Run a git command in the working directory: status, diff (staged for the index), log (max_count), add (paths), commit (message, optional paths).",
      input: type({
        command: type.enumerated(...GIT_COMMANDS),
        "paths?": where.array(),
        "staged?": type.boolean.describe("diff: whether to compare the index"),
        "max_count?": count("log: a number of commits"),
        "message?": type.string.describe("commit: the message"),
      }),
      handler: async (args, { signal }) =>
        run(
          await gitArgv(args, read, config.realRoot),
          gitEnv(config.env, config.realRoot),
          config.timeoutMs,
          signal,
        ),
    }),
  ];
}

export function configuredTools(config: ToolConfig): Tool[] {
  const { read, write } = resolvers(config);
  return [...fileTools(read, write), ...processTools(config, read)];
}
