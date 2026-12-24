import { expect, test } from "bun:test";
import { testRuntime } from "@corbits-experimental/core/testing";
import {
  textRef,
  type Command,
  type Director,
} from "@corbits-experimental/core-protocol";

const set = (timerId: string, at: string): Command => ({
  type: "append",
  event: { kind: "timer.set", data: { timerId, at } },
});

// Sets `done` for 10:01, and moves it to 10:02 when `nudge` fires at 10:00:30.
const moving: Director = {
  ref: "moving",
  hash: "moving-v1",
  decide: (_state, cause) => {
    if (cause.type === "started") {
      return [
        set("done", "2026-11-24T10:01:00.000Z"),
        set("nudge", "2026-11-24T10:00:30.000Z"),
      ];
    }
    if (cause.type !== "input") return [];
    const { timerId } = cause.event.data as { timerId?: string };
    if (timerId === "nudge") return [set("done", "2026-11-24T10:02:00.000Z")];
    return [{ type: "complete", output: textRef(String(timerId)) }];
  },
};

test("a timer set again before it fires fires at its new time only [timer.replaces]", async () => {
  await using app = testRuntime({ now: "2026-11-24T10:00:00.000Z" });
  const ran = await app.operator.run(moving);
  expect(ran.status).toBe("completed");
  expect(ran.state.status.endedAt).toBe("2026-11-24T10:02:00.000Z");
});
