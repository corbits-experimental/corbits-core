// The layers inside a package, each importing only itself and those below it.
// .dependency-cruiser.cjs checks them, with the rules between packages.

const SDK = "^packages/sdk/src/";
const ENGINE = "^packages/sdk/src/internal/(?!app/)";

// The folders of the composition layer, each with those it may import beside
// the words they all share, the files that lie flat in `app/`: from what a
// definition is made of up to a runtime and the one a test holds.
const APP = "^packages/sdk/src/internal/app/";
const LAYERS = {
  agent: [],
  flow: [],
  node: [],
  run: [],
  plan: ["flow"],
  chat: ["agent", "run"],
  runs: ["agent", "chat", "node", "run"],
  runtime: ["node", "run", "runs"],
  testing: ["run", "runtime"],
};

// The layers of the protocol's own code, the lowest first: each may import
// itself and those before it.
const PROTOCOL = "packages/protocol/src/internal";
const PROTOCOL_LAYERS = [
  // The plain values, their ids and how one is read.
  "shapes",
  // The event format, and where an event holds its values.
  "events",
  // A run's state, folded from its events.
  "projections",
  // What a run asks of the outside.
  "ports",
  // What a director is, and the modules it carries.
  "modules",
  // Large values kept out of the log.
  "blobs",
  // The chain over a log, and its signatures.
  "integrity",
  // Which event may follow a state.
  "transition",
  // What a node does for its runs.
  "node",
  // Values as bytes on the wire.
  "codec",
  // Calls from an executor to a node.
  "transport",
];

// The conformance code of the protocol, and the files at its root but the two
// entries, which put the layers over them together.
const CONFORMANCE = "^packages/protocol/src/conformance/";
const CORPUS = `${CONFORMANCE}(?!index\\.ts$|bun\\.ts$)[^/]+\\.ts$`;

/** @type {import('dependency-cruiser').IForbiddenRuleType[]} */
const layers = [
  ...PROTOCOL_LAYERS.slice(0, -1).map((layer, i) => ({
    name: `protocol-${layer}-imports-down`,
    comment: `${PROTOCOL}/${layer} may import itself and the layers below it, never one above: move what both need down to the lowest layer that owns it, or pass it in.`,
    severity: "error",
    from: { path: `^${PROTOCOL}/${layer}/` },
    to: { path: `^${PROTOCOL}/(${PROTOCOL_LAYERS.slice(i + 1).join("|")})/` },
  })),
  {
    name: "protocol-top-imports-no-layer",
    comment:
      "The files beside the protocol's layers (the clock, randomness, the version) are what every layer may use: they may import only each other, and a new file belongs in a layer.",
    severity: "error",
    from: { path: `^${PROTOCOL}/[^/]+\\.ts$` },
    to: { path: `^${PROTOCOL}/[^/]+/` },
  },
  {
    name: "protocol-node-by-blobs-doors",
    comment: `${PROTOCOL}/node asks blobs/ whole questions: how an event is stored and taken back (writing.ts), what a run's bytes, records and limits are (bytes.ts, erased.ts, held.ts, spill.ts) and a log read filled (filled-log.ts). How a blob is named, kept, capped or deleted again is blobs/'s own: give one of these files what the node needs to know.`,
    severity: "error",
    from: { path: `^${PROTOCOL}/node/` },
    to: {
      path: `^${PROTOCOL}/blobs/`,
      pathNot: `^${PROTOCOL}/blobs/(bytes|erased|filled-log|held|spill|writing)\\.ts$`,
    },
  },
  {
    name: "app-words-import-no-folder",
    comment:
      "The files that lie flat in src/internal/app are the words its folders share: they may import each other and the engine, and none of the folders.",
    severity: "error",
    from: { path: `${APP}[^/]+$` },
    to: { path: `${APP}[^/]+/` },
  },
  ...Object.entries(LAYERS).map(([folder, below]) => ({
    name: `app-${folder}-imports-below`,
    comment: `src/internal/app/${folder} may import the words of app/ ${below.length === 0 ? "and none of the other folders" : `and, of the other folders, ${below.join(", ")}`}: the imports of the composition layer point one way.`,
    severity: "error",
    from: { path: `${APP}${folder}/` },
    to: {
      path: `${APP}[^/]+/`,
      pathNot: `${APP}(${[folder, ...below].join("|")})/`,
    },
  })),
  {
    name: "conformance-corpus-below",
    comment:
      "The files at the root of the protocol's conformance code read the corpus, match an answer and ask the pure subjects: they may import nothing of stepped/, node/ or cases/. Only the entries index.ts and bun.ts stand over all of them.",
    severity: "error",
    from: { path: CORPUS },
    to: { path: CONFORMANCE, pathNot: CORPUS },
  },
  {
    name: "conformance-stepped-over-corpus",
    comment:
      "conformance/stepped plays a conversation of rows on a testee: it may import the files at the root and itself, never the suites (cases/), the node testee (node/) or an entry.",
    severity: "error",
    from: { path: `${CONFORMANCE}stepped/` },
    to: { path: CONFORMANCE, pathNot: [CORPUS, `${CONFORMANCE}stepped/`] },
  },
  {
    name: "conformance-suites-apart",
    comment:
      "conformance/cases (the suites) and conformance/node (the node testee) stand over the stepped rows side by side: neither may import the other or an entry.",
    severity: "error",
    from: { path: `${CONFORMANCE}(cases|node)/` },
    to: {
      path: CONFORMANCE,
      pathNot: [CORPUS, `${CONFORMANCE}(stepped|$1)/`],
    },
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
];

module.exports = { ENGINE, layers };
