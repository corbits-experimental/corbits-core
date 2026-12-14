import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ToolCall,
  type ToolResult,
  type Tools,
} from "@corbits-experimental/core-protocol";
import { context, live } from "@corbits-experimental/core-protocol/conformance";
import { createToolsPosix, type ToolsPosixOptions } from "../index.ts";

const scratch = mkdtempSync(join(tmpdir(), "intx-tools-posix-"));
export const removeScratch = (): void => {
  rmSync(scratch, { recursive: true, force: true });
};
let dirs = 0;
export const freshDir = (): string => {
  dirs += 1;
  const dir = join(scratch, `w${String(dirs)}`);
  mkdirSync(dir);
  return dir;
};

// The test process's environment without the variables that point git at
// a repository: the pre-commit hook runs these tests with GIT_DIR,
// GIT_INDEX_FILE and the like exported for the repository being committed
// to, and a git run under them would act on it, not on the test's own.
export const gitFree: Record<string, string | undefined> = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
);

const GIT_IDENTITY = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};

export interface Fixture {
  tools: Tools;
  dir: string;
  call(name: string, args?: Record<string, unknown>): Promise<ToolResult>;
}

export function fixture(options: Partial<ToolsPosixOptions> = {}): Fixture {
  const dir = freshDir();
  const tools = createToolsPosix({
    workdir: dir,
    env: { ...gitFree, ...GIT_IDENTITY },
    ...options,
  });
  return {
    tools,
    dir,
    async call(name, args = {}) {
      const call: ToolCall = { id: "c1", name, arguments: args };
      const result = await tools.run({ call, grants: [] }, context(), live());
      if (!result.ok) {
        throw new Error(`unexpected Failure: ${result.error.code}`);
      }
      return result.output.result;
    },
  };
}

export const ok = (content: string): ToolResult => ({ callId: "c1", content });
export const err = (content: string): ToolResult => ({
  callId: "c1",
  content,
  isError: true,
});
