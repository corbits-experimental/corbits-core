import { afterEach, expect, test } from "bun:test";
import { copyWorkspace, removeWorkspaces, violations } from "./planted.ts";

afterEach(removeWorkspaces);

test.each([
  ["shapes", "../events/schema", "protocol-shapes-imports-down"],
  ["blobs", "../node/start", "protocol-blobs-imports-down"],
  ["node", "../blobs/taking-back", "protocol-node-by-blobs-doors"],
  ["node", "../blobs/stored", "protocol-node-by-blobs-doors"],
])(
  "inside the protocol, a file of %s/ importing %s fails",
  (folder, to, rule) => {
    const file = `packages/protocol/src/internal/${folder}/planted.ts`;
    const dir = copyWorkspace({ [file]: `export * from "${to}.ts";\n` });
    expect(violations(dir)).toContain(rule);
  },
);
