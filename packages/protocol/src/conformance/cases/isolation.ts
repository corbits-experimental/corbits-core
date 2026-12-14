import type { Isolation } from "../../internal/ports/driven.ts";
import type { ToolDefinition } from "../../internal/shapes/inference.ts";
import type { SidecarSpec } from "../../internal/shapes/misc.ts";
import { rowCases } from "../stepped/cases.ts";
import type { Case } from "./support.ts";

export interface IsolationFixture {
  // A sidecar the adapter can start.
  spec: SidecarSpec;
  // A tool that sidecar runs which answers a call with arguments
  // `{ name }` with the text of the material delivered under `name`, as its
  // result's string content. Without one, the rows that need a tool to read
  // what was delivered are left out.
  reader?: string;
  // A sidecar that says `hello` and dies as the first message reaches it,
  // for an adapter whose sidecars can die. Without one, the rows on a lost
  // sidecar are left out.
  dying?: SidecarSpec;
}

// The reader as a tool a sidecar runs, for an adapter's fixture: a plain
// value, so any tool runner (the kit's `runSidecar`, an in-process one)
// takes it as it is.
export const isolationReaderTool: ToolDefinition & {
  handler(
    args: Readonly<Record<string, unknown>>,
    use: { credential(name: string): string | undefined },
  ): string;
} = {
  name: "read",
  description: "the material delivered under `name`",
  inputSchema: { type: "object" },
  handler: (args, { credential }) => credential(String(args["name"])) ?? "",
};

// The isolation port as conversation rows
// (conformance/conversations/isolation.jsonl): the runner seals each
// delivery for the sidecar's key by the envelope recipe of the crypto port. Each row
// stops the sidecars it starts.
export const isolationCases: readonly Case<Isolation, IsolationFixture>[] =
  rowCases(["isolation.jsonl"]);
