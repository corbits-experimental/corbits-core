// An agent can start a run as a tool call. Another agent in its `tools` is
// one: the call is answered by the child's end, and the model picks it by
// its `description`. `asTool` says more: it takes a director by its ref
// alone, gives the tool a name of its own, and with `wait: false` the call
// is answered at once with the child's run id, and the child's end reaches
// the agent later as a turn of its own. Either way a call asks the access
// port once, with the director's word, before the child starts. An agent
// that ends asks its live children to stop.

import { agent, asTool } from "@corbits-experimental/core";
import { calls, testRuntime } from "@corbits-experimental/core/testing";

const reviewer = agent({
  name: "reviewer",
  description: "Review a change.",
  instructions: "Review the change you are given in one line.",
});
const reviewLater = asTool(
  { ref: "reviewer" },
  {
    name: "review_later",
    description: "Start a review and carry on.",
    wait: false,
  },
);
const lead = agent({
  name: "lead",
  instructions: "Have changes reviewed and report what the reviews say.",
  tools: [reviewer, reviewLater],
  conversation: true,
});

// What the model replies, by the agent that asks it. No `tool` stands for a
// run, so the calls are made by name.
const leadSays = [
  calls("reviewer", { change: "Add pools." }),
  "The review says: looks good.",
  calls("review_later", { change: "Drop version 1." }),
  "Started; I will report back.",
  "The later review says: it needs a migration.",
];
const reviewerSays = ["Looks good.", "Needs a migration."];
await using app = testRuntime({
  replies: ({ options }) => {
    const isReviewer = options?.systemPrompt?.startsWith("Review the change");
    return (isReviewer ? reviewerSays : leadSays).shift() ?? "";
  },
});

const chat = app.chat(lead);
console.log(await chat.send("Review Add pools.")); // "The review says: looks good."

// `send` waits until the lead and its children have settled, so it gives
// what the lead says once the later review has reached it.
const report = await chat.send("Review Drop version 1; do not wait.");
const children = Object.values((await chat.run.state()).children);
const later = children.at(-1);
console.log(later?.directorRef); // "reviewer"
const review = app.open(reviewer, later?.childRunId ?? "");
console.log(await review.output()); // "Needs a migration."
console.log(report); // "The later review says: it needs a migration."
