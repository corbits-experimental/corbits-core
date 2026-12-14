// The tagline workflow: a loop whose body is a one-step workflow around an
// editing agent, a tool step that publishes the result, and a send for when
// the loop does not converge.

import type { Tool } from "@corbits-experimental/core-adapter-kit";
import {
  callTool,
  say,
  type ScriptedReply,
} from "@corbits-experimental/core-adapter-inference-scripted";
import type { Director } from "@corbits-experimental/core-protocol";
import {
  defineAgent,
  defineWorkflow,
  from,
  loop,
  object,
  run,
  send,
  tool,
  type LoopContext,
} from "@corbits-experimental/core";
import { countWords, WORD_COUNT } from "./support.ts";

const MAX_PASSES = 4;

// The `publish` step's handler: a tool on the tools port, named by the
// step. It records what it published so the caller can show it.
export function publishTool(published: string[]): Tool {
  return {
    name: "publishTagline",
    description: "Publish the accepted tagline.",
    inputSchema: { type: "object" },
    handler: (args) => {
      const tagline = String(args["shorten"] ?? "").trim();
      published.push(tagline);
      return { published: tagline };
    },
  };
}

const taglineEditor: Director = defineAgent({
  id: "tagline-editor",
  systemPrompt: [
    "You shorten marketing taglines.",
    'Your input is JSON: { "tagline", "maxWords" }.',
    "Call word_count to measure a tagline; do not count by eye.",
    "Reply with the tagline alone.",
  ].join("\n"),
  tools: [WORD_COUNT],
});

// A loop body is a director of its own; each iteration is a child run of it.
const revisionPass: Director = defineWorkflow({
  id: "tagline-revision-pass",
  steps: {
    shorten: run(taglineEditor, { input: from("input") }),
  },
});

interface Pass {
  tagline: string;
  maxWords: number;
}
interface BodyOutput {
  shorten: string;
}

// Pure: they run inside `decide`, again on every replay.
const stillTooLong = ({ input, output }: LoopContext): boolean =>
  countWords((output as BodyOutput).shorten) > (input as Pass).maxWords;
const nextPass = ({ input, output }: LoopContext): Pass => ({
  ...(input as Pass),
  tagline: (output as BodyOutput).shorten.trim(),
});

export const taglineWorkflow: Director = defineWorkflow({
  id: "tagline-review",
  steps: {
    revise: loop(revisionPass, {
      while: stillTooLong,
      carry: nextPass,
      input: from("input"),
      maxIterations: MAX_PASSES,
      onFailure: "giveUp",
    }),
    publish: tool("publishTagline", {
      input: object({ shorten: from("steps.revise.output.output.shorten") }),
    }),
    giveUp: send("editor@example.com", {
      subject: "Tagline did not converge",
      input: from("steps.revise.input"),
    }),
  },
});

// Every director a run of the workflow may name, for the runtime's registry.
export const DIRECTORS: Readonly<Record<string, Director>> = {
  [taglineWorkflow.ref]: taglineWorkflow,
  [revisionPass.ref]: revisionPass,
  [taglineEditor.ref]: taglineEditor,
};

// A tagline four words too long for the trigger's `maxWords`.
const TAGLINE =
  "Interchange runs durable auditable portable agents on swappable modules";
export const TRIGGER = {
  type: "manual",
  payload: { tagline: TAGLINE, maxWords: 6 },
};
export const PUBLISHED = "Interchange runs durable auditable portable agents";

// What the scripted editor says for each pass: measure, then reply.
function editorScript(replies: readonly string[]): ScriptedReply[] {
  let current = TAGLINE;
  return replies.flatMap((reply) => {
    const measured = callTool(WORD_COUNT.name, { text: current });
    current = reply;
    return [measured, say(reply)];
  });
}

// An editor that reaches `maxWords` on the second pass.
export const SCRIPT = editorScript([`${PUBLISHED} on`, PUBLISHED]);

// An editor that never shortens the tagline.
export const STUBBORN_SCRIPT = editorScript(
  Array.from({ length: MAX_PASSES }, () => TAGLINE),
);
