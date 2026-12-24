// A step that runs only sometimes stands behind an `if`. The condition
// reads the workflow's input or what an earlier step gave, so it goes the
// same way when the function runs again. A step the function does not come
// to leaves no trace: the log has no word of it.

import { agent, type, workflow } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const writer = agent({
  name: "writer",
  instructions: "Write a one-line notice for the news you are given.",
});
const translator = agent({
  name: "translator",
  instructions: "Translate the text you are given into French.",
});

const notice = workflow({
  name: "notice",
  version: "1",
  input: type({ news: "string", language: "string" }),
  uses: [writer, translator],
  *run(flow, { news, language }) {
    const draft = yield* flow.child(writer, news);
    if (language !== "fr") return { draft };
    const translate = yield* flow.child(translator, draft);
    return { draft, translate };
  },
});

await using app = testRuntime({
  replies: ["Closed Friday.", "Closed Friday.", "Fermé vendredi."],
});
const news = "The shop closes on Friday.";

const english = await app.start(notice, { news, language: "en" });
console.log(await english.output()); // {"draft": "Closed Friday."}
console.log(Object.keys((await english.state()).steps)); // ["writer"]

const french = await app.start(notice, { news, language: "fr" });
console.log(await french.output()); // {"draft": "Closed Friday.", "translate": "Fermé vendredi."}
console.log(Object.keys((await french.state()).steps)); // ["writer", "translator"]
