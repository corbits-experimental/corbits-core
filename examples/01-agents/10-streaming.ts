// `onDelta` hears each fragment of a reply, text, thinking or a tool call,
// before the reply is done. The log records only the finished turn. The
// scripted model sends one fragment for each text or thinking block of its
// reply, so this reply, one block of thinking and one of text, arrives as two
// fragments.

import { runLocal, say } from "@corbits-experimental/core-local";
import { defineAgent } from "@corbits-experimental/core";

const agent = defineAgent({
  id: "poet",
  systemPrompt: "Write a haiku about the topic.",
  inference: { thinking: { enabled: true } },
});

const fragments: string[] = [];
const result = await runLocal(agent, {
  input: "Rain.",
  script: [say("Rain on the window", { thinking: "Five, seven, five." })],
  // A terminal would print each fragment as it comes. Here they are kept
  // so the example can print them all at the end.
  onDelta: (delta) => {
    // The union is open: a kind of fragment this code does not know is
    // skipped, so a later one breaks nothing here.
    switch (delta.type) {
      case "thinking":
        fragments.push(delta.thinking);
        break;
      case "text":
        fragments.push(delta.text);
        break;
      case "tool_call":
        // Opened with "" once the tool is known, then its arguments' JSON
        // text piece by piece; none in this reply.
        fragments.push(`${delta.name}: ${delta.argumentsJson}`);
        break;
      default:
    }
  },
});

console.log(fragments); // ["Five, seven, five.", "Rain on the window"]
console.log(result.output); // "Rain on the window"
