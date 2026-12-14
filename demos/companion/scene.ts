// What every beat of the story plays on, and what beats read alike.
import type { HubClient } from "@corbits-experimental/core-client";
import type { Event } from "@corbits-experimental/core-protocol";
import type { BodyChild } from "./mind/bodies.ts";
import type { Child } from "./mind/child.ts";
import { PERSON, SIGNALS, type Body } from "./mind/config.ts";
import { check, type Records } from "./mind/records.ts";

export interface Scene {
  readonly client: HubClient;
  readonly records: Records;
  readonly minds: Readonly<Record<string, Child>>;
  readonly core2: Child;
  readonly basic: Child;
  readonly dataDir: string;
  // Where the bodies write each line they play, as a WAV file.
  readonly audioDir: string;
  // The story's recording of the person (voice.ts, makeFixture).
  readonly fixture: string;
  // Saves a PNG of each of `bodies` as they are after `beat`.
  shoot(beat: number, bodies: readonly Child[]): Promise<void>;
  // Starts a body again.
  wake(body: Body): Child;
}

export const said = (c: BodyChild): string => String(c.payload["text"] ?? "");
export const saying =
  (text: string) =>
  (c: BodyChild): boolean =>
    said(c).includes(text);

export async function since(records: Records): Promise<number> {
  return (await records.children()).length;
}

// The person's message `text`, recorded after `after`, as principal person.
export async function told(
  records: Records,
  text: string,
  after: number,
): Promise<Event> {
  const message = await records.event(
    `the message "${text}"`,
    (e) =>
      e.kind === "input.message" &&
      JSON.stringify(e.data.message).includes(text),
    after,
  );
  check(
    message.kind === "input.message" && message.data.principal === PERSON,
    `the body told run pip "${text}", as principal person`,
  );
  return message;
}

// What a body shows, as it reports it on every change (body/src/ui.cpp,
// Ui::report), less the leading `look`: Pip's look and the panel's
// portrait; the labels of the buttons A, B and C, empty where one is
// hidden, the default starred; what shows beside Pip, as the panel's
// layout and its widgets; and the page of Pip's line in the bubble.
export interface Look {
  readonly text: string;
  readonly portrait: string;
  readonly buttons: string;
  readonly layout: string;
  readonly widgets: readonly string[];
  readonly bubble: string;
}

function lookOf(line: string): Look | undefined {
  const m =
    /^look (\S+ (\S+) \[([^\]]*)\] (?:(exclusive|stacked|compact)\{([^}]*)\} )?(.*))$/u.exec(
      line,
    );
  if (!m) return undefined;
  const [, text = "", portrait = "", buttons = "", layout = "", inside = ""] =
    m;
  const widgets = inside === "" ? [] : inside.split("; ");
  return { text, portrait, buttons, layout, widgets, bubble: m[6] ?? "" };
}

// The fields after the run id of the last line `body` printed starting
// with `word` about `runId`.
export const printed = (body: Child, word: string, runId: string): string[] =>
  body.lines
    .map((l) => l.text.split(" "))
    .findLast((f) => f[0] === word && f[1] === runId) ?? [];

// How many lines `body` has printed: what it shows from now on is read
// after them.
export const mark = (body: Child): number => body.lines.length;

// The first look `body` showed after its `from`th line that is `expected`
// or passes it, waited for until `deadline`; checked.
export async function shows(
  body: Child,
  from: number,
  expected: string | ((l: Look) => boolean),
  deadline = Date.now() + 20_000,
): Promise<Look> {
  const found = body.lines
    .slice(from)
    .flatMap((l) => lookOf(l.text) ?? [])
    .find((l) =>
      typeof expected === "string" ? l.text === expected : expected(l),
    );
  if (found) {
    check(true, `${body.name.replace(/^body-/u, "")} shows ${found.text}`);
    return found;
  }
  if (body.process.exitCode !== null || Date.now() > deadline) {
    throw new Error(`${body.name}: never showed ${String(expected)}`);
  }
  await Bun.sleep(100);
  return shows(body, from, expected, deadline);
}

// The body's own sound `name` (body/src/voice.cpp, kChimes), played after
// its `from`th line: it prints `sound NAME` as one starts. Waited for until
// `deadline`; checked.
export async function sounds(
  body: Child,
  from: number,
  name: string,
  deadline = Date.now() + 20_000,
): Promise<void> {
  if (body.lines.slice(from).some((l) => l.text === `sound ${name}`)) {
    check(true, `${body.name.replace(/^body-/u, "")} played its ${name} sound`);
    return;
  }
  if (body.process.exitCode !== null || Date.now() > deadline) {
    throw new Error(`${body.name}: never played its ${name} sound`);
  }
  await Bun.sleep(100);
  return sounds(body, from, name, deadline);
}

// A body child `body` holds, live, once its work on it is in flight.
export function working(
  records: Records,
  from: number,
  text: string,
  body = "basic",
): Promise<BodyChild> {
  return records.until(`${body} saying "${text}"`, async () => {
    const live = (await records.children())
      .slice(from)
      .find(
        (c) =>
          c.body === body && c.status === undefined && said(c).includes(text),
      );
    if (live === undefined) return;
    const events = await records.events(live.childRunId);
    return events.some((e) => e.kind === "intent.tools.run") ? live : undefined;
  });
}

// `body` woke after `after` and Pip said nothing of it: the wake moved Pip
// there with its waking face, and started no turn of the model's.
export async function wokeQuietly(
  records: Records,
  body: string,
  after = 0,
): Promise<void> {
  const woke = await records.event(
    `${body}'s wake`,
    (e) =>
      e.kind === "input.signal" &&
      e.data.signalName === SIGNALS.awake &&
      (e.data.payload as { body?: string }).body === body,
    after,
  );
  check(
    woke.kind === "input.signal" && woke.data.principal === PERSON,
    `${body} announced itself to run pip, as principal person`,
  );
  const face = await records.child(
    `${body}'s waking face`,
    { ref: "face", body },
    (c) => c.payload["woke"] === woke.at,
  );
  // Long enough for any turn the wake started to be on the log.
  await Bun.sleep(1_000);
  const turns = (await records.events()).filter(
    (e) => e.seq > woke.seq && e.kind.startsWith("intent.inference"),
  );
  const children = await records.children();
  const lines = children
    .slice(children.findIndex((c) => c.childRunId === face.childRunId) + 1)
    .filter((c) => c.ref === "say" && c.body === body);
  check(
    turns.length === 0 && lines.length === 0,
    `${body} woke soon after Pip last spoke and Pip said nothing: ${face.childRunId} moved Pip there, with no model turn`,
  );
}
