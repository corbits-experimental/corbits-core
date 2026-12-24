import { expect, test } from "bun:test";
import { defineModule, Failure } from "@corbits-experimental/core-protocol";
import { call, defineWorkflow, map, run } from "../internal/lower.ts";
import { editor } from "./workflow-fixtures.ts";

// What a map decides is in the corpus (conformance/workflow/decide/map.jsonl);
// what it carries as a director, its directors and modules, is here.

test("a map's step names the directors and modules the workflow carries: the director a map's step starts is in the workflow's directors [sdk.module.carried][sdk.workflow.define.directors]", () => {
  const director = defineWorkflow({
    id: "w",
    steps: { each: map(run(editor)) },
  });
  expect(director.directors).toEqual([editor]);
  const post = defineModule({
    name: "post",
    ops: { send: { input: Failure, output: Failure } },
  });
  const sending = defineWorkflow({
    id: "w",
    steps: { each: map(call(post.ops.send)) },
  });
  expect(sending.modules?.map((module) => module.name)).toEqual(["post"]);
});
