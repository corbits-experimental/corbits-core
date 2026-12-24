import type { Adapters } from "./internal/app/node/options.ts";
import type { RuntimeOptions } from "./internal/app/runtime/options.ts";
import type { Duration } from "./internal/app/json.ts";
import { after } from "./internal/app/run/answers.ts";
import { assembled, type Runtime } from "./internal/app/runtime/runtime.ts";
import type { Inside } from "./internal/app/runtime/door.ts";
import {
  scripted,
  type Answers,
  type Asked,
  type ModelReply,
  type Scripted,
} from "./internal/app/testing/replies.ts";
import { TestTime } from "./internal/app/testing/time.ts";

export {
  calls,
  says,
  scripted,
  type Answers,
  type ModelReply,
} from "./internal/app/testing/replies.ts";

export interface TestRuntime extends Runtime {
  /** What the model was asked, in order. */
  readonly asked: readonly Asked[];
  /** The replies nobody has asked for yet. */
  readonly left: readonly ModelReply[];
  /** Lets time pass, for what waits beside a person or a message. */
  pass(time: Duration): Promise<void>;
}
export interface TestOptions<A extends Adapters = Adapters> extends Omit<
  RuntimeOptions<A>,
  "inference" | "clock" | "setTimer"
> {
  /** When it begins, as ISO text. */
  readonly now?: string;
  readonly replies?: readonly ModelReply[] | Answers;
}

// Nobody but the test moves a run: one that waits while no other is at work waits for ever.
const othersRest =
  ({ node }: Inside) =>
  async (): Promise<boolean> => {
    if (!node.isAtWork()) return false;
    await after(1);
    return true;
  };

/** A runtime for a test: no model, no wait for the clock, and every workflow run from its start at each decision. */
export function testRuntime<A extends Adapters = Adapters>({
  replies = [],
  now = "2026-01-01T00:00:00Z",
  ...options
}: TestOptions<A> = {}): TestRuntime {
  const time = new TestTime(now);
  const model = scripted(replies, { clock: time.clock });
  let port: Scripted | undefined;
  const { made, inside } = assembled(
    {
      ...options,
      clock: time.clock,
      setTimer: time.setTimer,
      inference: (onDelta) => (port = model(onDelta)),
    },
    othersRest,
  );
  time.attach(inside);
  const asked = (): readonly Asked[] => port?.requests ?? [];
  return Object.defineProperties(
    { ...made, pass: (wait: Duration) => time.pass(wait) },
    {
      asked: { get: asked },
      left: {
        get: () =>
          typeof replies === "function" ? [] : replies.slice(asked().length),
      },
    },
  ) as unknown as TestRuntime;
}
