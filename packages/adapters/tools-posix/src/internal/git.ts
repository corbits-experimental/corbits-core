import { dirname } from "node:path";
import type { Resolve } from "./files.ts";
import { relativeTo } from "./paths.ts";

export const GIT_COMMANDS = ["status", "diff", "log", "add", "commit"] as const;

export interface GitArgs {
  command: (typeof GIT_COMMANDS)[number];
  paths?: string[];
  staged?: boolean;
  max_count?: number;
  message?: string;
}

const DEFAULT_LOG = 20;
const MAX_LOG = 200;

// Repository-level settings that would let a model turn `git add` or
// `git commit` into arbitrary execution (hooks, fsmonitor, external diff
// and textconv drivers) are switched off per call. Pathspec magic is off so a
// path is only ever a path.
const HARDENING = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "--no-pager",
  "--literal-pathspecs",
];

// Variables that would point git at a repository other than the workdir's.
const REDIRECTING = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_CONFIG",
];

export function gitEnv(
  base: Record<string, string | undefined>,
  realRoot: string,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...base };
  for (const name of REDIRECTING) delete env[name];
  // Without a ceiling, a workdir that is not itself a repository would have
  // git walk up and act on whichever enclosing repository it finds.
  env["GIT_CEILING_DIRECTORIES"] = dirname(realRoot);
  env["GIT_TERMINAL_PROMPT"] = "0";
  return env;
}

async function pathspecs(
  raw: readonly string[],
  resolvePath: Resolve,
  realRoot: string,
): Promise<string[]> {
  const resolved = await Promise.all(raw.map((p) => resolvePath(p)));
  return resolved.map((p) => relativeTo(realRoot, p));
}

// Builds the argv for one allowed git invocation; anything not modelled here
// cannot be expressed, which is the point of the subset.
export async function gitArgv(
  args: GitArgs,
  resolvePath: Resolve,
  realRoot: string,
): Promise<string[]> {
  const paths = await pathspecs(args.paths ?? [], resolvePath, realRoot);
  const tail = paths.length > 0 ? ["--", ...paths] : [];
  const base = ["git", ...HARDENING];
  switch (args.command) {
    case "status":
      return [...base, "status", "--short", "--branch", ...tail];
    case "diff": {
      const cached = args.staged === true ? ["--cached"] : [];
      return [
        ...base,
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        ...cached,
        ...tail,
      ];
    }
    case "log": {
      const count = Math.min(args.max_count ?? DEFAULT_LOG, MAX_LOG);
      return [
        ...base,
        "log",
        "--oneline",
        `--max-count=${String(Math.floor(count))}`,
        ...tail,
      ];
    }
    case "add":
      if (paths.length === 0)
        throw new Error("git add needs at least one path");
      return [...base, "add", ...tail];
    case "commit": {
      const { message } = args;
      if (message === undefined || message.trim() === "") {
        throw new Error("git commit needs a non-empty message");
      }
      return [...base, "commit", "--no-verify", "-m", message, ...tail];
    }
  }
}
