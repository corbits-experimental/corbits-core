// The JSON a hub conversation carries, as the conversation testee's
// `feed` takes it.

import type { ConversationTestee } from "@corbits-experimental/core-protocol/conformance";

export type Json = Parameters<ConversationTestee["feed"]>[1];
