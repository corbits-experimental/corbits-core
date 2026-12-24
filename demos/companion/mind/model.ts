// The mind's model: Anthropic's when ANTHROPIC_API_KEY is set, otherwise
// one answering by cue. A cue reads the conversation the
// request carries, never how many requests came before, so any mind worker
// answers a request as any other would, a worker that took the run over
// from a dead one included. It thinks for a while before it answers, so a
// worker can be killed mid-thought.
import { anthropic, type RuntimeOptions } from "@corbits-experimental/core";
import {
  calls,
  scripted,
  type Answers,
} from "@corbits-experimental/core/testing";
import type { ContentBlock, Turn } from "@corbits-experimental/core-protocol";
import { TIMING, TOOLS } from "./config.ts";

// It reads ANTHROPIC_API_KEY itself, once it is first asked.
export const mindModel = anthropic("claude-sonnet-5-5");

type Reply =
  | { readonly say: string }
  | { readonly call: string; readonly args: Record<string, unknown> };

interface Cue {
  // Matched against the latest user turn: its text, or `tool:<name>:<screen>`
  // and `tool-error:<name>:<screen>` for a tool's result, `screen` the one of
  // SCREENS it was asked to show.
  readonly when: RegExp;
  readonly reply: Reply;
}

// The screens the scripted mind shows, by the names its cues know them by: the story's tilt, and one of each other widget for a live body.
const SCREENS = {
  tilt: [
    "root = Stack([title, tilt, choices])",
    'title = Text("Desk tilt")',
    'tilt = BigNumber(1.8, "deg", "left to right")',
    "choices = Buttons(fix, later)",
    'fix = Button("Help", @ToAssistant("How do I level it?"))',
    `later = Button("Later", @ToAssistant("I'll level it later."))`,
  ],
  files: [
    "root = Stack([title, files])",
    'title = Text("Downloads")',
    'files = List(["notes.txt", "desk-manual.pdf", "level.png", "todo.txt", "receipt.pdf"])',
  ],
  height: [
    "root = Stack([title, height])",
    'title = Text("Desk height")',
    'height = Gauge(74, 60, 125, "sitting", "cm")',
  ],
  goal: [
    "root = Stack([ask, pick])",
    'ask = Text("Pick a goal.")',
    "pick = Buttons(timer, level)",
    'timer = Button("Timer", @ToAssistant("Time my standing."), "clock")',
    'level = Button("Level", @ToAssistant("Is the desk level?"), "chart")',
  ],
  tidying: [
    "root = Stack([title, done])",
    'title = Text("Tidying")',
    'done = Bar(3, 5, "3 of 5 files")',
  ],
  tip: [
    "root = Stack([tip, words])",
    "tip = Row([icon, heading])",
    'icon = Icon("information")',
    'heading = Text("Tip of the day")',
    'words = Text("Stand for 20 minutes in every hour.")',
  ],
} as const;

const show = (screen: keyof typeof SCREENS): Reply => ({
  call: TOOLS.screen,
  args: { source: SCREENS[screen].join("\n") },
});
type ToolCall = Extract<ContentBlock, { type: "tool_call" }>;
const shownBy = (call: ToolCall | undefined): string =>
  Object.entries(SCREENS).find(
    ([, lines]) => lines.join("\n") === call?.arguments["source"],
  )?.[0] ?? "";

const CUES: readonly Cue[] = [
  { when: /mind has started/u, reply: { say: "[asleep] Zzz..." } },
  {
    when: /body core2 just woke/u,
    reply: { say: "[waking] Morning! I'm Pip. What are we up to today?" },
  },
  {
    when: /standing desk/iu,
    reply: {
      say: "[happy] A standing desk! Tell me when it's up and I'll check it's level.",
    },
  },
  // Any later wake the model is shown has nothing to tell: Pip keeps quiet.
  { when: /just woke/u, reply: { say: "[idle]" } },
  {
    when: /which body/iu,
    reply: { say: "[happy] New body, same Pip! Is that standing desk up yet?" },
  },
  { when: /is the desk level/iu, reply: show("tilt") },
  {
    when: /^tool:show_screen:tilt/u,
    reply: { say: "[puzzled] Almost: it tips left." },
  },
  { when: /in my downloads/iu, reply: show("files") },
  {
    when: /^tool:show_screen:files/u,
    reply: { say: "[idle] Five files to sort." },
  },
  { when: /how high/iu, reply: show("height") },
  {
    when: /^tool:show_screen:height/u,
    reply: { say: "[happy] Good for sitting." },
  },
  { when: /what shall we do/iu, reply: show("goal") },
  { when: /^tool:show_screen:goal/u, reply: { say: "[idle] Your call!" } },
  {
    when: /time my standing/iu,
    reply: { say: "[happy] Timer set: twenty minutes." },
  },
  { when: /how far along/iu, reply: show("tidying") },
  {
    when: /^tool:show_screen:tidying/u,
    reply: { say: "[happy] Nearly there!" },
  },
  { when: /give me a tip/iu, reply: show("tip") },
  {
    when: /^tool:show_screen:tip/u,
    reply: { say: "[happy] Try it today!" },
  },
  {
    when: /^tool-error:show_screen/u,
    reply: { say: "[puzzled] My screen came out scrambled. Try me again?" },
  },
  {
    when: /level it\?/iu,
    reply: {
      say: "[idle] Loosen the bolts, level each foot, then tighten.",
    },
  },
  {
    when: /level it later/iu,
    reply: { say: "[happy] No rush. The desk will wait, and so will I." },
  },
  {
    when: /still there/iu,
    reply: { say: "[happy] Still here! Same conversation, other body." },
  },
  {
    when: /check next/iu,
    reply: { say: "[idle] Tighten the leg bolts, then measure again." },
  },
  {
    when: /^tool:tidy_folder/u,
    reply: { say: "[happy] Tidying Downloads now. Shake me to stop!" },
  },
  {
    when: /^tool-error:tidy_folder/u,
    reply: { say: "[idle] Okay, I'll leave Downloads alone." },
  },
  { when: /task finished/u, reply: { say: "[proud] Downloads is tidy!" } },
  {
    when: /tidy/iu,
    reply: { call: TOOLS.tidy, args: { folder: "Downloads" } },
  },
  {
    when: /about yourself/iu,
    reply: {
      say: "[happy] I'm Pip, a small robot who lives on your desk and thinks on your laptop, whichever body I happen to be in today. I show you screens and ask before I touch your files. Shake me and I stop.",
    },
  },
  {
    when: /hear me/iu,
    reply: { say: "[happy] Loud and clear! I heard every word." },
  },
  {
    when: /no speech model/u,
    reply: {
      say: "[puzzled] I can record you, but this laptop has no speech model to understand it yet.",
    },
  },
  {
    when: /could not make out/u,
    reply: { say: "[puzzled] Sorry, I didn't catch that. Say it again?" },
  },
  {
    when: /shook you/u,
    reply: { say: "[alarmed] Whoa! I stopped the tidy. Still here, though." },
  },
];

const FALLBACK: Reply = {
  say: "[puzzled] I'm a scripted mind: ask me whether the desk is level.",
};

// The latest user turn as a cue reads it.
function cueText(turns: readonly Turn[]): string {
  const last = turns.findLast((t) => t.role === "user");
  if (!last) return "";
  // Inputs that arrive together share one user turn: the cue is the last.
  const block = last.content.at(-1);
  if (block?.type === "text") return block.text;
  if (block?.type !== "tool_result") return "";
  const call = turns
    .flatMap((t) => t.content)
    .filter((b) => b.type === "tool_call")
    .findLast((b) => b.id === block.callId);
  return `${block.isError ? "tool-error" : "tool"}:${call?.name ?? ""}:${shownBy(call)}`;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

// The reply the cues give a request, after the model's thinking time.
const byCue: Answers = async ({ turns }, signal) => {
  await sleep(TIMING.thinkMs, signal);
  const text = cueText(turns);
  const reply = CUES.find((c) => c.when.test(text))?.reply ?? FALLBACK;
  return "say" in reply ? reply.say : calls(reply.call, reply.args);
};

// Who answers in the model's place, where it has no key, and what the mind
// says of it. The key itself is never logged.
export function answers(): {
  readonly inference?: NonNullable<RuntimeOptions["inference"]>;
  readonly kind: string;
} {
  return process.env["ANTHROPIC_API_KEY"]
    ? { kind: "anthropic" }
    : { inference: scripted(byCue), kind: "scripted cues" };
}
