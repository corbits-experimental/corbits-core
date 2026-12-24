// Prints the hash of every pinned definition, as JSON, with the source of
// the package that makes them minified as it is loaded: laid out anew, and
// every local name another. Run as a process of its own by pins.test.ts.

import { realpathSync } from "node:fs";

const core = realpathSync(
  Bun.fileURLToPath(import.meta.resolve("@corbits-experimental/core")),
).replace(/index\.ts$/u, "");
const minifier = new Bun.Transpiler({
  loader: "ts",
  target: "bun",
  minify: { identifiers: true, syntax: true, whitespace: true },
} as never);

Bun.plugin({
  name: "rewritten",
  setup: (build) => {
    build.onLoad({ filter: /\/src\/.*\.ts$/u }, async ({ path }) => {
      const source = await Bun.file(path).text();
      if (!path.startsWith(core)) {
        return { contents: source, loader: "ts" };
      }
      return { contents: minifier.transformSync(source), loader: "js" };
    });
  },
});

const { agents } = await import("./pins-agents.ts");
const { workflows } = await import("./pins-workflows.ts");
const { agent } = await import("@corbits-experimental/core");
const hashes = Object.fromEntries(
  Object.entries({ ...agents, ...workflows }).map(([name, { definition }]) => [
    name,
    definition.hash,
  ]),
);
// The text of one of its functions, to see that it was rewritten.
console.log(JSON.stringify({ agent: agent.toString(), hashes }));
