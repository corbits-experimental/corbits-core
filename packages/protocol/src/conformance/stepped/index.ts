// Conversations: stepped rows, the runner that plays them,
// and the testees it plays them on, in process or over stdio.
export { asIs, readRows, rowCase, rowCases, type Adapt } from "./cases.ts";
export { runConversations } from "./corpus.ts";
export { inProcessTestee, type Target } from "./in-process.ts";
export { portsTestee } from "./ports.ts";
export type {
  AwaitStep,
  CallOptions,
  CallStep,
  Given,
  Hello,
  Outcome,
  RowReport,
  Started,
  Step,
  SteppedRow,
  // The entry's `Testee` is the pure rows' (rows.ts); a conversation
  // testee is exported by this name only, so neither hides the other.
  Testee as ConversationTestee,
} from "./row.ts";
export { runRow } from "./run.ts";
export { serveTestee } from "./serve.ts";
export { stdioTestee } from "./stdio.ts";
export type { WireReply, WireRequest } from "./wire.ts";
