import type { Blobs } from "./blobs.ts";
import type { Crypto } from "./crypto.ts";
import type {
  Access,
  Inference,
  Isolation,
  Secrets,
  Tools,
  Messaging,
} from "./driven.ts";
import type { Inbox } from "./inbox.ts";
import type { Lease } from "./lease.ts";
import type { LogStore } from "./log-store.ts";

export interface Ports {
  logStore: LogStore;
  lease: Lease;
  inbox: Inbox;
  inference: Inference;
  tools: Tools;
  messaging: Messaging;
  access: Access;
  secrets: Secrets;
  isolation: Isolation;
  crypto: Crypto;
  blobs: Blobs;
}
