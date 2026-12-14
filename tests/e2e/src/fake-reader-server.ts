// The reference testee's sidecar command: the kit's `runSidecar` with the
// isolation conformance fixture's reader.
import { runSidecar } from "@corbits-experimental/core-adapter-kit";
import { isolationReaderTool } from "@corbits-experimental/core-protocol/conformance";

await runSidecar({ tools: [isolationReaderTool] });
