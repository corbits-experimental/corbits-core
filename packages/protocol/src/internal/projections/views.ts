import {
  children,
  messages,
  type ChildrenView,
  type MessagesView,
} from "./children.ts";
import {
  conversation,
  tools,
  type ConversationView,
  type ToolsView,
} from "./conversation.ts";
import { gates, type GatesView } from "./gates.ts";
import { inFlight, type InFlightView } from "./in-flight.ts";
import { isolation, type IsolationView } from "./isolation.ts";
import { runStatus, type RunStatusView } from "./run-status.ts";
import { signals, type SignalsView } from "./signals.ts";
import { steps, type StepsView } from "./steps.ts";
import { timers, type TimersView } from "./timers.ts";
import { usage, type UsageView } from "./usage.ts";

export interface Views {
  readonly status: RunStatusView;
  readonly steps: StepsView;
  readonly conversation: ConversationView;
  readonly inFlight: InFlightView;
  readonly gates: GatesView;
  readonly signals: SignalsView;
  readonly timers: TimersView;
  readonly children: ChildrenView;
  readonly messages: MessagesView;
  readonly usage: UsageView;
  readonly isolation: IsolationView;
  readonly tools: ToolsView;
}

// Each view's reducer; the draft type is each reducer's own business.
export const VIEWS = {
  status: runStatus,
  steps,
  conversation,
  inFlight,
  gates,
  signals,
  timers,
  children,
  messages,
  usage,
  isolation,
  tools,
} as const;

export type ViewName = keyof Views;

// The views a `RunState` holds, by name, so a node serves each one without a
// list of its own.
export const VIEW_NAMES: readonly ViewName[] = Object.keys(VIEWS) as ViewName[];
