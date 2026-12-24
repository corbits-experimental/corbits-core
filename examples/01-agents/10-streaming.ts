// A reply can be read as it comes. Looping over what `send` gives hears each
// part of it, text, thinking or a tool the model calls, before the reply is
// done. The log records only the finished turn. The scripted model sends one
// part for each text or thinking block of its reply, so this reply, one block
// of thinking and one of text, arrives as two parts. The same reply can also
// be awaited, for the whole of it. Only a conversation has `send`, so the
// poet is one.

import { agent } from "@corbits-experimental/core";
import { says, testRuntime } from "@corbits-experimental/core/testing";

const poet = agent({
  name: "poet",
  instructions: "Write a haiku about the topic.",
  inference: { thinking: { enabled: true } },
  conversation: true,
});

await using app = testRuntime({
  replies: [says("Rain on the window", { thinking: "Five, seven, five." })],
});

// A terminal would print each part as it comes. Here they are kept so the
// example can print them all at the end.
const fragments: string[] = [];
const reply = app.chat(poet).send("Rain.");
for await (const part of reply) {
  fragments.push(part.type === "tool" ? part.tool : part.text);
}

console.log(fragments); // ["Five, seven, five.", "Rain on the window"]
console.log(await reply); // "Rain on the window"
