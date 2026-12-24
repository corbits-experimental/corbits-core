// With this file, `apps/worker` runs a hub and worker like those of
// 01-hub-and-worker as processes of their own (apps/worker/README.md).
// The worker loads it as `DIRECTORS`: it holds the directors by ref, and
// what the scripted model replies.

import { agent } from "@corbits-experimental/core";

const hello = agent({ name: "hello", instructions: "Be brief." });

export const directors = { [hello.ref]: hello };
export const script = ["Hello!"];
