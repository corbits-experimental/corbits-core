// Writes what is generated from @corbits-experimental/core-protocol:
// schema/protocol.schema.json, the JSON Schema form of every shape it exports
//, schema/ports/<port>.port.json, each port's operations,
// and EXPORTS.md, every name it exports. The protocol's
// tests fail while either is stale.
// Usage: bun run schema (from the repository root)

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { formatted } from "./conformance.ts";
import { exportsDocument } from "./exports.ts";
import { protocolJsonSchema } from "./json-schema.ts";
import { portDescriptions } from "./port-descriptions.ts";

// Formatted as `bun run fmt` would leave it, so fmt:check passes on a
// freshly written file.
async function write(path: string, text: string): Promise<void> {
  writeFileSync(path, await formatted(path, text));
}

const schemaPath = join(import.meta.dir, "../schema/protocol.schema.json");
const { document, fallbacks } = protocolJsonSchema();
await write(schemaPath, JSON.stringify(document));
for (const { def, code } of fallbacks) {
  console.warn(`schema: ${def} fell back on ${code}; name it in the spec`);
}
console.log(`schema: wrote ${String(Object.keys(document.$defs).length)} defs`);
const ports = Object.entries(portDescriptions());
await Promise.all(
  ports.map(([port, description]) =>
    write(
      join(import.meta.dir, `../schema/ports/${port}.port.json`),
      JSON.stringify(description),
    ),
  ),
);
console.log(`schema: wrote ${String(ports.length)} port descriptions`);
await write(
  join(import.meta.dir, "../../../.ai/docs/EXPORTS.md"),
  exportsDocument(),
);
console.log("schema: wrote .ai/docs/EXPORTS.md");
