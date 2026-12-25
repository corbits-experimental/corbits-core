import type { Labels } from "@corbits-experimental/core-protocol";
import type { Agent } from "../agent/spec.ts";
import type { Chat, ChatOptions } from "../chat/types.ts";
import type { AnyDirector, BeforeOf, OutOf, Typed } from "../typed.ts";
import type { Gate, Given, Run, StartOptions } from "../run/types.ts";

/** One face for a runtime in this process and for a hub. */
export interface Runs<S = StartOptions> {
  start<In, Out>(
    director: Typed<In, Out>,
    ...given: Given<In, S>
  ): Promise<Run<Out>>;
  open(runId: string): Run;
  /** A run of this definition or of one of its `previous`, so it may give what either gives. A run of another is refused as it is read. */
  open<D extends AnyDirector>(
    director: D,
    runId: string,
  ): Run<OutOf<D> | BeforeOf<D>>;
  chat<Out>(
    agent: Agent<Out, true>,
    options?: Omit<S, "trigger"> & Pick<ChatOptions, "onGate">,
  ): Chat<Out>;
  /** Every gate open now, of the runs with these labels. */
  gates(query?: { labels?: Labels }): Promise<Gate[]>;
  /** The runs not yet ended that no other run started. After a crash, ask each how it stands and this runtime goes on with it. */
  live(query?: { labels?: Labels }): Promise<Run[]>;
  /** The runs that no other run started, ended ones too: the one that moved last is the last. */
  runs(query?: { labels?: Labels }): Promise<Run[]>;
}
