// Layering and public/private API rules from AGENTS.md, checked on imports.
// scripts/check-deps.ts checks the same layering on package.json and tsconfig
// references; the two must agree.

// One workspace package: an adapter, another package, an app, the examples,
// a demo or a test suite.
// Adapters come first so `packages/adapters/x` is not read as `packages/adapters`.
const PACKAGE =
  "(packages/adapters/[^/]+|packages/[^/]+|apps/[^/]+|examples|demos/[^/]+|tests/[^/]+)";
const WORKSPACE = "^(packages|apps|examples|demos|tests)/";
const SDK = "^packages/sdk/src/";
const ENGINE = "^packages/sdk/src/internal/(?!app/|local/)";

// Where execution starts: a package's public entries, an app's program, an
// example and its companion, a test, a script, and a file the code runs as a
// process of its own rather than importing. Everything else must be
// reachable from one.
const ENTRY = [
  `^${PACKAGE}/src/index\\.ts$`,
  "^packages/protocol/src/conformance/(index|bun)\\.ts$",
  "^packages/sdk/src/(testing|sqlite|stored|plan|node|lint)\\.c?[jt]s$",
  // Programs that tests start by path, and what the compiler must refuse.
  "^packages/(sdk|service)/src/__tests__/(app/)?(programs|wrong)/[^/]+\\.ts$",
  // A process of its own, which pins.test.ts starts by path.
  "^tests/e2e/src/pins-rewritten\\.ts$",
  "^apps/[^/]+/src/main\\.ts$",
  "^examples/[0-9]{2}-[^/]+/[0-9]{2}-[^/]+\\.ts$",
  // A demo's programs, and the processes its launcher starts by path.
  "^demos/[^/]+/[^/]+\\.ts$",
  "^demos/companion/mind/(hub|mind|keeper)\\.ts$",
  "\\.test\\.ts$",
  "^scripts/[^/]+\\.ts$",
  "^packages/[^/]+/scripts/[^/]+\\.ts$",
  "(^|/)fake-[^/]+-server\\.ts$",
];

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "protocol-imports-nothing",
      comment:
        "@corbits-experimental/core-protocol is L0: it may not import any other workspace package.",
      severity: "error",
      from: { path: "^packages/protocol/" },
      to: { path: WORKSPACE, pathNot: "^packages/protocol/" },
    },
    {
      name: "only-protocol",
      comment:
        "executor, hub, client and adapter-kit may import @corbits-experimental/core-protocol and nothing else from the workspace.",
      severity: "error",
      from: {
        path: "^packages/([^/]+)/",
        pathNot: "^packages/(protocol|adapters|sdk|service)/",
      },
      to: { path: WORKSPACE, pathNot: "^packages/(protocol|$1)/" },
    },
    {
      name: "engine-only-protocol",
      comment:
        "The engine of @corbits-experimental/core, everything of its src/internal but app/ and local/, compiles definitions to directors and runs nothing: it may import @corbits-experimental/core-protocol and itself, and nothing else from the workspace or of the layer above it.",
      severity: "error",
      from: { path: ENGINE },
      to: { path: WORKSPACE, pathNot: ["^packages/protocol/", ENGINE] },
    },
    {
      name: "engine-definition-below",
      comment:
        "definition/ is what any definition is written, named and hashed with, and the lowest layer of the engine: it may import nothing else of the package.",
      severity: "error",
      from: { path: `${SDK}internal/definition/` },
      to: { path: SDK, pathNot: `${SDK}internal/definition/` },
    },
    {
      name: "engine-decision-over-definition",
      comment:
        "decision/ is what any decide is written with: of the package it may import definition/ and nothing else.",
      severity: "error",
      from: { path: `${SDK}internal/decision/` },
      to: { path: SDK, pathNot: `${SDK}internal/(definition|decision)/` },
    },
    {
      name: "engine-directors-apart",
      comment:
        "agent/, workflow/, durable/ and director/ each make directors in their own way: each may import definition/, decision/ and itself, and never another of them.",
      severity: "error",
      from: { path: `${SDK}internal/(agent|workflow|durable|director)/` },
      to: { path: SDK, pathNot: `${SDK}internal/(definition|decision|$1)/` },
    },
    {
      name: "engine-by-its-doors",
      comment:
        "The rest of @corbits-experimental/core imports the engine by lower.ts and durable.ts, and the gate a run is parked at by decision/parked.ts, never another file behind them.",
      severity: "error",
      from: { path: SDK, pathNot: [ENGINE, "/__tests__/"] },
      to: {
        path: ENGINE,
        pathNot: `${SDK}internal/(lower|durable|decision/parked)\\.ts$`,
      },
    },
    {
      name: "composition-over-executor-and-adapters",
      comment:
        "@corbits-experimental/core, the composition layer, may import @corbits-experimental/core-protocol, @corbits-experimental/core-executor, @corbits-experimental/core-adapter-kit and adapters, and nothing else from the workspace (never the hub, its client or the service). Nothing in packages/ may import them: the rules above hold every lower layer to its own imports.",
      severity: "error",
      from: { path: "^packages/sdk/" },
      to: {
        path: WORKSPACE,
        pathNot:
          "^packages/(protocol|executor|adapter-kit|adapters/[^/]+|sdk)/",
      },
    },
    {
      name: "only-protocol-or-kit",
      comment:
        "An adapter may import @corbits-experimental/core-protocol and @corbits-experimental/core-adapter-kit and nothing else from the workspace; never another adapter.",
      severity: "error",
      from: { path: "^packages/adapters/([^/]+)/" },
      to: {
        path: WORKSPACE,
        pathNot: "^packages/(protocol|adapter-kit|adapters/$1)/",
      },
    },
    {
      name: "no-deep-imports",
      comment:
        "A package's public API is exactly its package.json exports map. Import @corbits-experimental/<name> (or a declared subpath), never a file inside it.",
      severity: "error",
      from: {},
      to: { couldNotResolve: true, path: "^@corbits-experimental/[^/]+/" },
    },
    {
      name: "no-relative-cross-package",
      comment:
        "A relative import may not leave its own package; import the other package by its name so its exports map applies.",
      severity: "error",
      from: { path: `^${PACKAGE}/` },
      to: { dependencyTypes: ["local"], pathNot: "^$1/" },
    },
    {
      name: "scripts-import-by-name",
      comment:
        "A root script imports a workspace package by its name, so the package's exports map applies; never by a path into it.",
      severity: "error",
      from: { path: "^scripts/" },
      to: { dependencyTypes: ["local"], pathNot: "^scripts/" },
    },
    {
      name: "examples-stand-alone",
      comment:
        "An example reads top to bottom on its own: it may import its own companion (NN-slug.<role>.ts beside it) and workspace packages by name, never another example or a shared helper.",
      severity: "error",
      from: { path: "^examples/([0-9]{2}-[^/]+/[0-9]{2}-[^./]+)" },
      to: { path: "^examples/", pathNot: "^examples/$1\\." },
    },
    {
      name: "no-internal-cross-package",
      comment: "src/internal/** is private to the package that contains it.",
      severity: "error",
      from: { path: `^${PACKAGE}/` },
      to: { path: `^${PACKAGE}/src/internal/`, pathNot: "^$1/" },
    },
    {
      name: "no-circular",
      comment: "Circular imports hide the real layering; break the cycle.",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "reachable-from-an-entry",
      comment:
        "A module no entry point reaches is dead code: delete it, or import it from what uses it.",
      severity: "error",
      from: { path: ENTRY },
      to: {
        path: WORKSPACE,
        pathNot: [...ENTRY, "\\.d\\.ts$"],
        reachable: false,
      },
    },
    {
      name: "not-to-unresolvable",
      comment: "Every import must resolve.",
      severity: "error",
      from: {},
      to: { couldNotResolve: true },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: { path: "(^|/)(node_modules|\\.tsbuild|\\.pio)/" },
    // typescript 7.0 has no in-process API that dependency-cruiser 18.8 can
    // use (it supports <7.0 and >=7.1), so swc parses the sources.
    parser: "swc",
    // Read only once dependency-cruiser can load the installed compiler;
    // until then @corbits-experimental/* resolves through the workspace symlinks Bun installs.
    tsConfig: { fileName: "tsconfig.json" },
    // The exports map is the public API: anything it does not list must fail
    // to resolve, which no-deep-imports then reports.
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      // Packages that publish only import/require conditions (nodemailer,
      // imapflow, postal-mime, cedar-wasm) resolve to nothing without these.
      conditionNames: ["import", "require", "node", "default"],
    },
  },
};
