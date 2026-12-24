// The tagline workflow: a loop whose body is a one-step workflow around an
// editing agent, a tool step that publishes the result, and a send for when
// the loop does not converge.

import { agent, tool, type, type Workflow } from "@corbits-experimental/core";
import { plan } from "@corbits-experimental/core/plan";
import type { ModelReply } from "@corbits-experimental/core/testing";
import { countWords, wordCount, type WordCount } from "./support.ts";

const MAX_PASSES = 4;

const Pass = type({ tagline: "string", maxWords: "number" });

// The workflow, whose editor measures with `measure`. What it publishes is
// put in `published`, so the caller can show it.
export function taglineWorkflow({
  published = [],
  measure = wordCount,
}: {
  readonly published?: string[];
  readonly measure?: WordCount;
} = {}): Workflow<typeof Pass.infer> {
  const publishTagline = tool({
    name: "publishTagline",
    description: "Publish the accepted tagline.",
    input: type({ shorten: "string" }),
    run: ({ shorten }) => {
      const tagline = shorten.trim();
      published.push(tagline);
      return { published: tagline };
    },
  });
  const taglineEditor = agent({
    name: "tagline-editor",
    instructions: [
      "You shorten marketing taglines.",
      'Your input is JSON: { "tagline", "maxWords" }.',
      "Call word_count to measure a tagline; do not count by eye.",
      "Reply with the tagline alone.",
    ].join("\n"),
    tools: [measure],
  });
  // A loop body is a workflow of its own; each iteration is a child run of it.
  const revisionPass = plan(
    { name: "tagline-revision-pass", input: Pass },
    (p) => ({ shorten: p.run("shorten", taglineEditor, p.input) }),
  );
  return plan({ name: "tagline-review", input: Pass }, (p) => {
    // `while` and `carry` are pure: they run inside `decide`, again on every
    // replay.
    const revise = p.loop("revise", revisionPass, p.input, {
      while: ({ input, output }) => countWords(output.shorten) > input.maxWords,
      carry: ({ input, output }) => ({
        ...input,
        tagline: output.shorten.trim(),
      }),
      maxIterations: MAX_PASSES,
      onFailure: "giveUp",
    });
    p.call("publish", publishTagline, { shorten: revise.output.shorten });
    p.send("giveUp", "editor@example.com", p.input, {
      subject: "Tagline did not converge",
    });
  });
}

// A tagline four words too long for the trigger's `maxWords`.
const TAGLINE =
  "Interchange runs durable auditable portable agents on swappable modules";
export const TRIGGER = {
  type: "manual",
  payload: { tagline: TAGLINE, maxWords: 6 },
};
export const PUBLISHED = "Interchange runs durable auditable portable agents";

// What the scripted editor says for each pass: measure, then reply.
function editorScript(replies: readonly string[]): ModelReply[] {
  let current = TAGLINE;
  return replies.flatMap((reply) => {
    const measured = wordCount.calls({ text: current });
    current = reply;
    return [measured, reply];
  });
}

// An editor that reaches `maxWords` on the second pass.
export const SCRIPT = editorScript([`${PUBLISHED} on`, PUBLISHED]);

// An editor that never shortens the tagline.
export const STUBBORN_SCRIPT = editorScript(
  Array.from({ length: MAX_PASSES }, () => TAGLINE),
);
